package scheduler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/consi/grosz/internal/events"
	"github.com/consi/grosz/internal/ocpp"
	"github.com/consi/grosz/internal/store"
	"github.com/consi/grosz/internal/tariff"
	"github.com/lorenzodonini/ocpp-go/ocpp1.6/types"
)

// Charger abstracts OCPP charge point operations for testability.
type Charger interface {
	ConnectorStatus(cpID string, connectorID int) (status string, txnID int, connected bool)
	RemoteStartTransaction(cpID, idTag string, connectorID int) error
	RemoteStopTransaction(cpID string, txnID int) error
	ClearChargingProfile(cpID string) error
	SetChargingProfile(cpID string, connectorID int, profile *types.ChargingProfile) error
	// Reconnect drops the charge point's OCPP websocket; the myenergi cloud
	// proxy reconnects on its own within about a minute.
	Reconnect(cpID string) error
	// Telemetry returns the latest metered values (MeterValues arrive only
	// during a transaction, about every 10-12 s).
	Telemetry(cpID string, connectorID int) Telemetry
}

// Telemetry is what the charger last metered, with receive times. It is the
// ground truth for "is the EVSE allowing / delivering power": the Zappi's
// StatusNotification can stay on Preparing for over an hour of charging.
type Telemetry struct {
	OfferedA  float64   // Current.Offered (A)
	OfferedAt time.Time // receive time; zero = never
	PowerW    float64   // Power.Active.Import (W)
	PowerAt   time.Time
}

// telemetryFresh is how old a reading may be to count as current.
const telemetryFresh = 45 * time.Second

// minChargeAmps: below this the Zappi does not charge (myenergi doc).
const minChargeAmps = 6.0

func (t Telemetry) offeredFresh(now time.Time) bool {
	return !t.OfferedAt.IsZero() && now.Sub(t.OfferedAt) <= telemetryFresh
}

func (t Telemetry) powerFresh(now time.Time) bool {
	return !t.PowerAt.IsZero() && now.Sub(t.PowerAt) <= telemetryFresh
}

// delivering reports whether the charger is metering real charging power.
func (s *Scheduler) delivering(cpID string, now time.Time) bool {
	t := s.charger.Telemetry(cpID, 1)
	return t.powerFresh(now) && t.PowerW >= 500
}

// evseHolds reports whether the EVSE is holding power back: fresh
// Current.Offered below 6 A, or (without fresh meter data) SuspendedEVSE.
func (s *Scheduler) evseHolds(cpID, status string, now time.Time) bool {
	t := s.charger.Telemetry(cpID, 1)
	if t.offeredFresh(now) {
		return t.OfferedA < minChargeAmps
	}
	return status == "SuspendedEVSE"
}

// ServerCharger adapts *ocpp.Server to the Charger interface.
type ServerCharger struct{ S *ocpp.Server }

func (a *ServerCharger) ConnectorStatus(cpID string, connID int) (string, int, bool) {
	cp := a.S.ChargePoint(cpID)
	if cp == nil || !cp.IsConnected() {
		return "", 0, false
	}
	snap := cp.Snapshot()
	c, ok := snap.Connectors[connID]
	if !ok {
		return "", 0, true
	}
	return c.Status, c.TransactionID, true
}

func (a *ServerCharger) RemoteStartTransaction(cpID, idTag string, connID int) error {
	return a.S.RemoteStartTransaction(cpID, idTag, connID)
}

func (a *ServerCharger) RemoteStopTransaction(cpID string, txnID int) error {
	return a.S.RemoteStopTransaction(cpID, txnID)
}

func (a *ServerCharger) ClearChargingProfile(cpID string) error {
	return a.S.ClearChargingProfile(cpID)
}

func (a *ServerCharger) SetChargingProfile(cpID string, connID int, p *types.ChargingProfile) error {
	return a.S.SetChargingProfile(cpID, connID, p)
}

func (a *ServerCharger) Reconnect(cpID string) error {
	return a.S.DropConnection(cpID)
}

func (a *ServerCharger) Telemetry(cpID string, connID int) Telemetry {
	var t Telemetry
	cp := a.S.ChargePoint(cpID)
	if cp == nil {
		return t
	}
	c, ok := cp.Snapshot().Connectors[connID]
	if !ok {
		return t
	}
	if m, ok := c.Measurements["Current.Offered"]; ok {
		t.OfferedA, t.OfferedAt = m.Value, m.SeenAt
	} else {
		for _, ph := range []string{".L1", ".L2", ".L3"} {
			if m, ok := c.Measurements["Current.Offered"+ph]; ok && (m.Value > t.OfferedA || t.OfferedAt.IsZero()) {
				t.OfferedA, t.OfferedAt = m.Value, m.SeenAt
			}
		}
	}
	if m, ok := c.Measurements["Power.Active.Import"]; ok {
		t.PowerW, t.PowerAt = m.Value, m.SeenAt
	}
	return t
}

// SchedulePeriod represents a single period in the charging schedule.
type SchedulePeriod struct {
	Start  time.Time `json:"start"`
	End    time.Time `json:"end"`
	Power  float64   `json:"power"`            // W, 0 = don't charge
	Price  float64   `json:"price"`            // PLN/kWh (volume-weighted average for sub-hour periods)
	Source string    `json:"source,omitempty"` // "auto" (omitted) or "user_force"
	// Reason explains why the planner picked this period (see Reason* consts).
	Reason string `json:"reason,omitempty"`
	// FillSoC > 0 means a cheap-fill period: the car limit is raised to it.
	FillSoC float64 `json:"fillSoc,omitempty"`
}

// IsForce reports whether the period was materialized from a user force override.
func (p SchedulePeriod) IsForce() bool { return p.Source == sourceUserForce }

const (
	sourceAuto      = "auto"
	sourceUserForce = "user_force"
)

// ScheduleSlot represents one day's charging plan.
type ScheduleSlot struct {
	Date      string           `json:"date"` // YYYY-MM-DD of the deadline day
	Deadline  time.Time        `json:"deadline"`
	Periods   []SchedulePeriod `json:"periods"`
	Cost      float64          `json:"cost"`
	Energy    float64          `json:"energy"`
	Cancelled bool             `json:"cancelled"`
}

// Schedule is a computed multi-day charging schedule.
type Schedule struct {
	Slots    []ScheduleSlot `json:"slots"`
	Cost     float64        `json:"cost"`     // estimated PLN (active slots)
	Energy   float64        `json:"energy"`   // total kWh (active slots)
	Deadline time.Time      `json:"deadline"` // latest departure covered

	Mode    string    `json:"mode,omitempty"`    // Mode* constant
	Target  float64   `json:"target,omitempty"`  // % the plan charges to
	ReadyBy time.Time `json:"readyBy,omitempty"` // when the target must be reached
	NeedKWh float64   `json:"needKwh,omitempty"` // wall kWh still needed
	Sig     string    `json:"sig,omitempty"`     // planner input signature (stickiness)

	// Diagnostics (not persisted): the previous plan was kept / the window
	// in progress was carried over unchanged.
	Sticky    bool `json:"-"`
	Committed bool `json:"-"`
	// ShortfallKWh > 0: the need cannot be met before ReadyBy.
	ShortfallKWh float64 `json:"shortfallKwh,omitempty"`
}

// ActivePeriods returns all periods from non-cancelled slots.
func (s *Schedule) ActivePeriods() []SchedulePeriod {
	if s == nil {
		return nil
	}
	var all []SchedulePeriod
	for _, slot := range s.Slots {
		if !slot.Cancelled {
			all = append(all, slot.Periods...)
		}
	}
	return all
}

// Scheduler orchestrates the cheapest-window charging algorithm.
type Scheduler struct {
	charger Charger
	tariff  tariff.Provider
	store   *store.Store
	events  *events.Bound
	log     *slog.Logger

	mu            sync.RWMutex
	current       *Schedule
	planMode      string            // last planner mode (also when nothing is planned)
	skipReason    string            // if non-empty, schedule was skipped
	skipReasonKey string            // i18n key for skip reason
	skipParams    map[string]string // parameters for the skip reason template

	notifyCh chan struct{} // trigger immediate recompute + control
	pokeCh   chan struct{} // trigger charging control only

	hookPlugKnown, hookPlugged bool // last plug state seen by OnConnectorStatus
	lastPlanDigest             string
	cancel                     context.CancelFunc

	debounceMu    sync.Mutex
	debounceTimer *time.Timer

	// User-driven mode changes are debounced 5s server-side so a rapid
	// Schedule → Off → Schedule misclick doesn't churn the charger. Only
	// the last requested mode applies. pendingMode is in-memory only: a
	// restart drops any in-flight pending change.
	modeDebounceMu    sync.Mutex
	modeDebounceTimer *time.Timer
	pendingMode       string
	pendingModeAt     time.Time

	// Cooldown tracking for cloud-proxied chargers (e.g. Zappi via myenergi cloud).
	// Commands are relayed slowly; duplicates queue up and cause issues.
	lastStartSent time.Time
	lastStopSent  time.Time

	// Profile bookkeeping (see profilectl.go): what the charger holds,
	// write backoff, and the last deferral logged.
	profileMu             sync.Mutex
	installedProf         installedProfile
	profileFailures       int
	profileBackoffUntil   time.Time
	profileDeferredLogged time.Time
	profileDeferredWhy    string
	profileNextAllowed    time.Time
	lastProfileOp         *profileOp
	userPriorityUntil     time.Time // user writes skip spacing/backoff until then
	attention             string    // non-empty: the charger does not follow, user should look

	// controlMu serializes charging control (loop, mode timer, HTTP) and
	// the completion of charger commands (ops.go).
	controlMu sync.Mutex
	// async: charger commands run off the caller's goroutine (runOp).
	async bool
	opWG  sync.WaitGroup
	// profileInFlight: a SetChargingProfile is on its way (single flight).
	profileInFlight atomic.Bool
	// offSince: when mode Off was applied (RemoteStop is only a fallback
	// if the car still draws power after offStopGrace).
	offSince time.Time
	// eagerTries counts paused-session starts for the current plug-in.
	eagerTries int
	// plugWait: why the last start waited for the car ("" = not waiting).
	plugWait            string
	plugConfirmPoll     func()
	lastPlugConfirmPoll time.Time
	plugConfirmPolls    int // requests for the current plug-in

	// Finishing recovery (see recoverFinishing): when the OCPP connection
	// was last dropped to unstick Finishing, and whether a start is due as
	// soon as the charger is back.
	lastFinishingReconnect time.Time
	finishingStartPending  bool

	// Pause bookkeeping: txn currently paused between plan blocks via the
	// profile (0 = not paused), and since when the charger has reported
	// SuspendedEVSE inside a charge period (watchdog).
	pausedTxnID        int
	evseSuspendedSince time.Time
	evseMisses         int
	lastFinishingStart time.Time

	carLimiter        CarLimiter
	lastCarLimitWrite time.Time
	lastPlugged       bool
	holdLogged        int // txn for which "kept open, charger idle" was logged

	// Tracks the last recompute timestamp. Periods of the previous schedule
	// whose End falls between lastRecomputeAt and now are candidates for
	// missed-period detection (no overlapping charging session).
	lastRecomputeAt time.Time

	onRecompute func() // optional callback fired after every recompute
}

// SetOnRecompute registers a callback invoked after every recompute (including
// skipped recomputes). Used to push schedule changes over SSE.
func (s *Scheduler) SetOnRecompute(fn func()) {
	s.mu.Lock()
	s.onRecompute = fn
	s.mu.Unlock()
}

func (s *Scheduler) fireOnRecompute() {
	s.mu.RLock()
	fn := s.onRecompute
	s.mu.RUnlock()
	if fn != nil {
		fn()
	}
}

// persistedScheduleKey is the settings key holding the JSON-encoded
// active schedule. Persisted across restarts so the original schedule
// survives a power loss / server crash and the system doesn't re-pick
// "current hour" simply because windowStart=now puts it in range.
const persistedScheduleKey = "scheduler.persisted_schedule"

// New creates a Scheduler, restores any persisted schedule, and starts
// its background loop.
func New(charger Charger, tp tariff.Provider, st *store.Store, log *slog.Logger) *Scheduler {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Scheduler{
		charger:  charger,
		tariff:   tp,
		store:    st,
		events:   events.For(events.SourceScheduler, st),
		log:      log.With("component", "scheduler"),
		notifyCh: make(chan struct{}, 1),
		pokeCh:   make(chan struct{}, 1),
		cancel:   cancel,
		async:    true,
	}
	s.loadPersistedSchedule()
	// The charger keeps its profile across our restarts; remembering what it
	// holds (and the write budget / backoff) avoids rewrites after deploys.
	s.loadProfileState()
	go s.loop(ctx)
	return s
}

// loadPersistedSchedule restores s.current from the settings store, pruning
// any slots whose every period ends before now. If the persisted blob is
// missing or empty, leaves s.current as nil (loop() will trigger a normal
// recompute on the first tick).
func (s *Scheduler) loadPersistedSchedule() {
	raw := s.store.GetDefault(persistedScheduleKey, "")
	if raw == "" {
		return
	}

	var sched Schedule
	if err := json.Unmarshal([]byte(raw), &sched); err != nil {
		s.log.Warn("failed to decode persisted schedule, ignoring", "err", err)
		s.events.Error(events.ActionLoadSchedule, nil, err)
		return
	}

	now := timeNow()
	dropped := 0
	keep := sched.Slots[:0]
	for _, slot := range sched.Slots {
		// Keep only slots that have at least one period ending in the future.
		live := false
		for _, p := range slot.Periods {
			if p.End.After(now) {
				live = true
				break
			}
		}
		if live {
			keep = append(keep, slot)
		} else {
			dropped++
		}
	}
	sched.Slots = keep

	if len(sched.Slots) == 0 {
		s.log.Info("persisted schedule had no live slots, starting fresh", "droppedPastSlots", dropped)
		s.events.Info(events.ActionLoadSchedule, nil,
			map[string]any{"restored": false, "droppedPastSlots": dropped},
		)
		return
	}

	s.mu.Lock()
	s.current = &sched
	s.mu.Unlock()

	activePeriods := 0
	for _, slot := range sched.Slots {
		if !slot.Cancelled {
			activePeriods += len(slot.Periods)
		}
	}
	s.log.Info("persisted schedule restored",
		"slots", len(sched.Slots),
		"activePeriods", activePeriods,
		"droppedPastSlots", dropped,
	)
	s.events.Info(events.ActionLoadSchedule, nil,
		map[string]any{
			"restored":         true,
			"slots":            len(sched.Slots),
			"activePeriods":    activePeriods,
			"droppedPastSlots": dropped,
		},
	)
}

// saveCurrent persists s.current (or empty string if nil) to the settings
// store. Called after every recompute and after every user mutation that
// changes the schedule. Caller must NOT hold s.mu: this method takes its
// own RLock.
func (s *Scheduler) saveCurrent() {
	s.mu.RLock()
	cur := s.current
	s.mu.RUnlock()

	if cur == nil {
		if err := s.store.Set(persistedScheduleKey, ""); err != nil {
			s.log.Warn("failed to clear persisted schedule", "err", err)
		}
		return
	}

	data, err := json.Marshal(cur)
	if err != nil {
		s.log.Warn("failed to encode schedule for persistence", "err", err)
		s.events.Error(events.ActionSaveSchedule, nil, err)
		return
	}
	if err := s.store.Set(persistedScheduleKey, string(data)); err != nil {
		s.log.Warn("failed to persist schedule", "err", err)
		s.events.Error(events.ActionSaveSchedule, nil, err)
	}
}

// Stop shuts down the scheduler.
func (s *Scheduler) Stop() {
	s.debounceMu.Lock()
	if s.debounceTimer != nil {
		s.debounceTimer.Stop()
	}
	s.debounceMu.Unlock()
	s.modeDebounceMu.Lock()
	if s.modeDebounceTimer != nil {
		s.modeDebounceTimer.Stop()
	}
	s.modeDebounceMu.Unlock()
	s.cancel()
}

// Schedule returns the current schedule, or nil if none.
func (s *Scheduler) Schedule() *Schedule {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.current == nil {
		return nil
	}
	cp := *s.current
	cp.Slots = make([]ScheduleSlot, len(s.current.Slots))
	for i, slot := range s.current.Slots {
		cp.Slots[i] = slot
		cp.Slots[i].Periods = make([]SchedulePeriod, len(slot.Periods))
		copy(cp.Slots[i].Periods, slot.Periods)
	}
	return &cp
}

// PlanMode returns the planner's last mode (Mode* constants).
func (s *Scheduler) PlanMode() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.planMode
}

// SkipReason returns why the schedule was skipped, or "" if active.
func (s *Scheduler) SkipReason() (string, string, map[string]string) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.skipReason, s.skipReasonKey, s.skipParams
}

// ReloadConfig drops the cached Config so the next recompute reads fresh
// values from the store, then triggers an immediate recompute. Call this
// whenever scheduler-relevant settings change.
func (s *Scheduler) ReloadConfig() {
	s.events.Info(events.ActionReloadConfig, nil,
		map[string]any{"invalidated": true},
	)
	s.NotifyImmediate()
}

// ClearSchedule removes the current schedule. The charger profile is left
// alone: with no plan it already holds (or will be given) 0 W, and a force
// session clears it only if it would actually deny power (ensureUnthrottled).
func (s *Scheduler) ClearSchedule() {
	s.mu.Lock()
	s.current = nil
	s.skipReason = ""
	s.skipReasonKey = ""
	s.skipParams = nil
	s.mu.Unlock()

	cpID := s.store.GetDefault("zappi.charge_box_id", "")
	s.log.Info("schedule cleared")
	s.events.Info(events.ActionClearSchedule,
		map[string]any{"cpID": cpID},
		map[string]any{"cleared": true},
	)
	s.saveCurrent()
}

// CancelSlot cancels a specific day's slot by date string (YYYY-MM-DD).
func (s *Scheduler) CancelSlot(date string) bool {
	s.mu.Lock()
	if s.current == nil {
		s.mu.Unlock()
		return false
	}
	found := false
	for i, slot := range s.current.Slots {
		if slot.Date == date && !slot.Cancelled {
			s.current.Slots[i].Cancelled = true
			found = true
			break
		}
	}
	if found {
		s.recalcTotals()
	}
	s.mu.Unlock()

	s.events.Info(events.ActionCancelSlot,
		map[string]any{"date": date},
		map[string]any{"found": found},
	)
	if found {
		s.saveCurrent()
		s.markUserAction()
		s.NotifyImmediate()
	}
	return found
}

// RestoreSlot restores a previously cancelled slot by date string (YYYY-MM-DD).
func (s *Scheduler) RestoreSlot(date string) bool {
	s.mu.Lock()
	if s.current == nil {
		s.mu.Unlock()
		return false
	}
	found := false
	for i, slot := range s.current.Slots {
		if slot.Date == date && slot.Cancelled {
			s.current.Slots[i].Cancelled = false
			found = true
			break
		}
	}
	if found {
		s.recalcTotals()
	}
	s.mu.Unlock()

	s.events.Info(events.ActionRestoreSlot,
		map[string]any{"date": date},
		map[string]any{"found": found},
	)
	if found {
		s.saveCurrent()
		s.markUserAction()
		s.NotifyImmediate()
	}
	return found
}

// recalcTotals updates the schedule's Cost and Energy from active slots.
// Must be called with mu held.
func (s *Scheduler) recalcTotals() {
	if s.current == nil {
		return
	}
	var cost, energy float64
	for _, slot := range s.current.Slots {
		if !slot.Cancelled {
			cost += slot.Cost
			energy += slot.Energy
		}
	}
	s.current.Cost = math.Round(cost*100) / 100
	s.current.Energy = math.Round(energy*100) / 100
}

// detectMissedPeriods scans the previous schedule for charging periods that
// elapsed since the last recompute and emits a `missed_period` system event
// for any that had no overlapping charging session: i.e. the car wasn't
// plugged in (or refused to charge) when its scheduled hour came.
//
// Detection is observability-only. The recompute logic separately drives a
// new schedule from current SoC; this function exists so a user reviewing
// the system_events log can see *why* the schedule has shifted to add
// recovery hours.
func (s *Scheduler) detectMissedPeriods(prev *Schedule) {
	now := timeNow()
	defer func() {
		s.mu.Lock()
		s.lastRecomputeAt = now
		s.mu.Unlock()
	}()

	if prev == nil {
		return
	}
	s.mu.RLock()
	last := s.lastRecomputeAt
	s.mu.RUnlock()
	if last.IsZero() {
		return // first recompute, no prior window to scan
	}

	for _, p := range prev.ActivePeriods() {
		if p.Power <= 0 {
			continue
		}
		// Only inspect periods that fully ended within the scan window
		// (last, now]. Periods still in progress or already finalised in a
		// prior recompute are skipped.
		if !p.End.After(last) || p.End.After(now) {
			continue
		}

		overlaps, err := s.store.SessionsOverlapping(p.Start, p.End)
		if err != nil {
			s.log.Debug("missed-period overlap query failed", "err", err)
			continue
		}
		hrs := p.End.Sub(p.Start).Hours()
		plannedKWh := math.Round(p.Power/1000*hrs*100) / 100
		input := map[string]any{
			"start":      p.Start.Format(time.RFC3339),
			"end":        p.End.Format(time.RFC3339),
			"plannedKWh": plannedKWh,
			"source":     p.Source,
		}
		if !overlaps {
			// No session at all: the car was not plugged in. Expected, not
			// a fault (the planner re-plans from the next SoC reading).
			s.log.Info("scheduled charging period passed without the car", "start", p.Start, "end", p.End)
			s.events.Info(events.ActionMissedPeriod, input, map[string]any{"reason": "car_not_plugged"})
			continue
		}
		// A session was open; sessions stay open while paused, so check
		// that energy actually flowed in the period.
		kwh, known, err := s.store.ChargedEnergy(p.Start, p.End)
		if err != nil || !known || kwh >= 0.1*plannedKWh || kwh >= 0.5 {
			continue
		}
		s.log.Warn("scheduled charging period missed (plugged, no energy)",
			"start", p.Start, "end", p.End, "plannedKWh", plannedKWh, "chargedKWh", kwh, "source", p.Source)
		s.events.Warn(events.ActionMissedPeriod, input,
			map[string]any{"reason": "no_energy", "chargedKWh": math.Round(kwh*100) / 100})
	}
}

// notifyDebounce is the delay before a debounced Notify fires.
const notifyDebounce = 5 * time.Second

// Notify triggers a debounced recompute and charge control check.
// Multiple calls within notifyDebounce are coalesced into one.
func (s *Scheduler) Notify() {
	s.debounceMu.Lock()
	defer s.debounceMu.Unlock()
	if s.debounceTimer != nil {
		s.debounceTimer.Stop()
	}
	s.debounceTimer = time.AfterFunc(notifyDebounce, func() {
		select {
		case s.notifyCh <- struct{}{}:
		default:
		}
	})
}

// NotifyUser is Notify for a user's schedule edit: the resulting profile
// write (if any) uses the user's share of the write budget, so it is not
// delayed by spacing or backoff of automatic writes.
func (s *Scheduler) NotifyUser() {
	s.markUserAction()
	s.Notify()
}

// NotifyRates is called when the known prices change: re-plan now.
func (s *Scheduler) NotifyRates() {
	s.events.Info(events.ActionRatesChanged, nil, map[string]any{"replan": true})
	s.NotifyImmediate()
}

// OnConnectorStatus routes a StatusNotification: a plug-state change
// re-plans, anything else only re-runs charging control.
func (s *Scheduler) OnConnectorStatus(status string) {
	plugged := isPluggedIn(status) || status == "Finishing"
	s.mu.Lock()
	changed := !s.hookPlugKnown || plugged != s.hookPlugged
	s.hookPlugKnown, s.hookPlugged = true, plugged
	s.mu.Unlock()
	if changed {
		s.NotifyImmediate()
		return
	}
	s.Poke()
}

// Poke runs charging control soon, without re-planning.
func (s *Scheduler) Poke() {
	select {
	case s.pokeCh <- struct{}{}:
	default:
	}
}

// NotifyImmediate triggers an immediate recompute and charge control check.
// Use for physical events (connector status changes, boot) that should not wait.
func (s *Scheduler) NotifyImmediate() {
	select {
	case s.notifyCh <- struct{}{}:
	default:
	}
}

// modeChangeDebounce is the window that absorbs UI mode-button misclicks
// (e.g., Schedule → Off → Schedule fired in under a second). Only the last
// requested mode in this window is applied. UI pulses the chosen button
// once per second for the duration so the user sees the countdown.
const modeChangeDebounce = 3 * time.Second

// RequestModeChange registers a user-driven mode change to be applied after
// modeChangeDebounce of silence. Subsequent calls within the window replace
// the pending mode and reset the timer.
//
// Callers MUST NOT also call store.Set("charger.mode", ...) or OnModeChanged
// directly: that path is the synchronous internal one. RequestModeChange
// is the UI-facing entry point and owns both the store update and the
// OnModeChanged invocation (in applyPendingMode).
func (s *Scheduler) RequestModeChange(newMode string) {
	s.modeDebounceMu.Lock()
	current := s.store.GetDefault("charger.mode", "schedule")
	s.pendingMode = newMode
	s.pendingModeAt = time.Now().Add(modeChangeDebounce)
	if s.modeDebounceTimer != nil {
		s.modeDebounceTimer.Stop()
	}
	s.modeDebounceTimer = time.AfterFunc(modeChangeDebounce, s.applyPendingMode)
	applyAt := s.pendingModeAt
	s.modeDebounceMu.Unlock()

	s.events.Info(events.ActionModeChangeRequested,
		map[string]any{"requested": newMode, "current": current},
		map[string]any{"applyAt": applyAt.Format(time.RFC3339), "debounceSeconds": int(modeChangeDebounce / time.Second)},
	)

	// Push the pending state out to any SSE listener so the UI's pulse
	// indicator picks up the timer immediately (without waiting for a
	// status poll). MUST be called outside modeDebounceMu: the broadcast
	// path calls PendingModeChange which re-acquires this mutex.
	s.fireOnRecompute()
}

// PendingModeChange returns the pending mode and apply timestamp, or
// ("", time.Time{}) when nothing is pending.
func (s *Scheduler) PendingModeChange() (string, time.Time) {
	s.modeDebounceMu.Lock()
	defer s.modeDebounceMu.Unlock()
	return s.pendingMode, s.pendingModeAt
}

// applyPendingMode is the timer callback fired modeChangeDebounce after the
// last RequestModeChange. Persists the new mode, clears any auto schedule
// when transitioning to off/force, and calls OnModeChanged.
func (s *Scheduler) applyPendingMode() {
	s.modeDebounceMu.Lock()
	pending := s.pendingMode
	s.pendingMode = ""
	s.pendingModeAt = time.Time{}
	s.modeDebounceMu.Unlock()

	if pending == "" {
		return
	}

	oldMode := s.store.GetDefault("charger.mode", "schedule")
	_ = s.store.Set("charger.mode", pending)
	if pending == "off" || pending == "force" {
		s.ClearSchedule()
	}
	s.OnModeChanged(oldMode, pending)

	// SSE push of the cleared pending state. OnModeChanged → NotifyImmediate
	// only triggers fireOnRecompute via the loop's recompute, which is
	// skipped for non-schedule modes, so without this call, the frontend
	// would never learn the pending change has applied and the pulse
	// indicator would never stop.
	s.fireOnRecompute()
}

// OnModeChanged is the synchronous user-driven mode-change entry point.
// Compared to a plain Notify():
//   - clears the start/stop cooldowns so a user click is never silently
//     swallowed by a stuck cloud-proxy timestamp from a prior attempt
//   - runs controlCharging synchronously (no 5s debounce, no 30s tick wait)
//     against the explicit new mode (so a rapid double-toggle doesn't race
//     the store)
//   - bypasses the SuspendedEV early-return: when the user explicitly forces
//     charging, we attempt the RemoteStartTransaction even though Zappi may
//     ignore it: the user's intent is honored and recorded in events
//   - schedules a follow-up recompute via NotifyImmediate so the schedule
//     view reflects the new mode (e.g., Off→Schedule needs to recompute)
func (s *Scheduler) OnModeChanged(oldMode, newMode string) {
	s.controlMu.Lock()
	s.lastStartSent = time.Time{}
	s.lastStopSent = time.Time{}
	s.offSince = time.Time{}
	if newMode == "off" {
		s.offSince = timeNow()
	}
	s.controlMu.Unlock()
	s.markUserAction()

	s.events.Info(events.ActionModeChange,
		map[string]any{"old": oldMode, "new": newMode},
		map[string]any{"clearedCooldowns": true},
	)

	s.controlChargingInternal(newMode, true)
	s.NotifyImmediate()
}

// UpdateSoC updates the estimated SoC after a charging session.
func (s *Scheduler) UpdateSoC(energyKWh float64) {
	capacity := s.store.GetFloat("scheduler.battery_capacity", 0)
	if capacity <= 0 || energyKWh <= 0 {
		return
	}
	// A fresh reading from the car already includes this session's energy;
	// adding it again double-counts (seen live: 54% + bogus 24.8 kWh → 100%).
	if ts, err := time.Parse(time.RFC3339, s.store.GetDefault("vehicle.battery_timestamp", "")); err == nil &&
		timeNow().Sub(ts) < 2*time.Hour {
		s.log.Debug("skip SoC estimate: vehicle SoC is fresh", "energy", energyKWh)
		return
	}
	currentSoC := s.store.GetFloat("scheduler.current_soc", 0)
	newSoC := math.Min(100, currentSoC+(energyKWh*chargeEfficiency/capacity*100))
	_ = s.store.Set("scheduler.current_soc", fmt.Sprintf("%.1f", newSoC))
	s.log.Info("SoC updated after session",
		"energy", energyKWh,
		"oldSoC", currentSoC,
		"newSoC", newSoC,
	)
	s.events.Info(events.ActionUpdateSoC,
		map[string]any{"energyKWh": energyKWh, "capacity": capacity},
		map[string]any{"oldSoC": currentSoC, "newSoC": newSoC},
	)
}

func (s *Scheduler) loop(ctx context.Context) {
	recomputeTicker := time.NewTicker(15 * time.Minute)
	controlTicker := time.NewTicker(30 * time.Second)
	defer recomputeTicker.Stop()
	defer controlTicker.Stop()

	isScheduleMode := func() bool {
		return s.store.GetDefault("charger.mode", "schedule") == "schedule" &&
			s.store.GetBool("scheduler.enabled", true)
	}

	// Initial recompute on startup, but only when no schedule was restored
	// from persistence. Skipping the initial recompute is the whole point of
	// persistence: the pre-crash schedule survives, and we don't accidentally
	// re-pick "current hour" just because windowStart=now puts it in range.
	// The regular 15-min ticker still drives recomputes, so live tariff
	// changes still take effect, just not as a knee-jerk on boot.
	s.mu.RLock()
	hasRestored := s.current != nil
	s.mu.RUnlock()
	if isScheduleMode() && !hasRestored {
		s.recompute()
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-recomputeTicker.C:
			if isScheduleMode() {
				s.recompute()
			}
		case <-controlTicker.C:
			s.controlCharging()
		case <-s.pokeCh:
			s.controlCharging()
		case <-s.notifyCh:
			if isScheduleMode() {
				s.recompute()
			}
			s.controlCharging()
		}
	}
}

// isPluggedIn returns true if the connector status indicates a car is present.
func isPluggedIn(status string) bool {
	switch status {
	case "Preparing", "Charging", "SuspendedEV", "SuspendedEVSE":
		return true
	}
	return false
}

// plugConfirmSlack: the car's own timestamp may be slightly earlier than the
// charger's plug-in notification.
const plugConfirmSlack = 5 * time.Minute

// plugConfirmPollEvery: while a start waits for the car's confirmation, ask
// the Renault poller for a fresh reading at most this often.
const plugConfirmPollEvery = 2 * time.Minute

// isVehiclePlugBlocked returns (blocked, reason). With the plug check on, a
// start needs positive confirmation from the car: Renault reports it plugged
// in, in a reading the car took after this plug-in (car timestamp no earlier
// than plugConfirmSlack before the charger's plug-in transition). Anything
// else blocks: "unplugged" (the car says so), "unconfirmed" (no reading
// since this plug-in yet), "no_data". So a car that is not ours never gets a
// RemoteStart, even when our car's data is old (car parked elsewhere).
func (s *Scheduler) isVehiclePlugBlocked() (blocked bool, reason string) {
	if !s.store.GetBool("vehicle.require_plug_check", false) {
		return false, ""
	}
	carTS, err := time.Parse(time.RFC3339, s.store.GetDefault("vehicle.battery_timestamp", ""))
	if err != nil {
		return true, "no_data"
	}
	plugIn, ok := s.store.LastPlugIn()
	fresh := !ok || !carTS.Before(plugIn.Add(-plugConfirmSlack))
	switch {
	case !fresh:
		return true, "unconfirmed"
	case s.store.GetDefault("vehicle.plug_status", "") != "1":
		return true, "unplugged"
	}
	return false, ""
}

// SetPlugConfirmPoller wires a request for a fresh car reading (Renault poll),
// used while a start waits for the car to confirm it is plugged in.
func (s *Scheduler) SetPlugConfirmPoller(fn func()) {
	s.mu.Lock()
	s.plugConfirmPoll = fn
	s.mu.Unlock()
}

// requestPlugConfirmation asks for a fresh car reading, rate limited.
func (s *Scheduler) requestPlugConfirmation() {
	now := timeNow()
	s.mu.Lock()
	fn := s.plugConfirmPoll
	every := plugConfirmPollEvery
	if s.plugConfirmPolls >= 10 { // a car that is not ours may stay for hours
		every = 15 * time.Minute
	}
	due := now.Sub(s.lastPlugConfirmPoll) >= every
	if due {
		s.lastPlugConfirmPoll = now
		s.plugConfirmPolls++
	}
	s.mu.Unlock()
	if fn != nil && due {
		fn()
	}
}

// remoteCmdCooldown is the minimum interval between sending the same type of
// remote command. The myenergi cloud proxy relays OCPP commands slowly;
// re-sending during this window queues duplicates.
const remoteCmdCooldown = 5 * time.Minute

// controlCharging starts transactions and steers the charger profile based on
// the current mode and schedule.
func (s *Scheduler) controlCharging() {
	mode := s.store.GetDefault("charger.mode", "schedule")
	s.controlChargingInternal(mode, false)
}

// offStopGrace: in Off, a RemoteStop is sent only if the car still draws
// power this long after the mode was applied (the hold did not take).
const offStopGrace = 2 * time.Minute

// suspendedEVSEGrace: a held EVSE inside a charge window for this long means
// the charger does not follow the profile grosz believes it holds.
const suspendedEVSEGrace = 3 * time.Minute

// maxEagerTries: paused-session RemoteStarts per plug-in.
const maxEagerTries = 2

// controlChargingInternal is the workhorse of controlCharging, with two
// extras to support explicit user-driven mode switches via OnModeChanged:
//   - modeOverride: lets the caller pin the mode for this invocation rather
//     than re-reading the store mid-flight (a rapid double-toggle race).
//   - forced: bypasses the SuspendedEV early-return so an explicit user
//     click on Force still attempts a RemoteStartTransaction (Zappi may
//     ignore it, but the user's intent is honored and recorded).
//
// Pausing is always a profile write: grosz never sends RemoteStop for plan
// reasons (a stopped Zappi parks in Finishing and rejects RemoteStart until
// re-plug). The only RemoteStop left is Off's fallback when the car keeps
// drawing power after the hold should have taken.
func (s *Scheduler) controlChargingInternal(mode string, forced bool) {
	s.controlMu.Lock()
	defer s.controlMu.Unlock()

	cpID := s.store.GetDefault("zappi.charge_box_id", "")
	if cpID == "" {
		return
	}

	status, txnID, connected := s.charger.ConnectorStatus(cpID, 1)
	if !connected {
		return
	}

	pluggedIn := isPluggedIn(status)
	hasTransaction := txnID > 0

	// Clear cooldowns when state confirms the command completed,
	// or when the car is unplugged (previous start is moot).
	if hasTransaction || !pluggedIn {
		s.lastStartSent = time.Time{}
	}
	if !hasTransaction {
		s.lastStopSent = time.Time{}
	}

	// Track plug state to restore the car's limit after a cheap fill or a
	// trip once the car leaves.
	plugNow := pluggedIn || status == "Finishing"
	justUnplugged := s.lastPlugged && !plugNow
	s.lastPlugged = plugNow
	if !plugNow {
		s.eagerTries = 0
		s.mu.Lock()
		s.plugWait = ""
		s.plugConfirmPolls = 0
		s.mu.Unlock()
	}
	s.mu.RLock()
	sched := s.current
	s.mu.RUnlock()
	if mode == "schedule" {
		s.manageCarLimit(sched, plugNow, justUnplugged)
	}

	// The profile follows the mode in every state, before anything else:
	// it is what actually lets the car charge or holds it.
	if mode == "schedule" {
		s.applyProfile(mode, sched)
	} else {
		s.applyProfile(mode, nil)
	}

	// Car declared it's done charging (battery full or EV decision). The OCPP
	// handler eagerly finalizes the DB session on this transition. Don't start
	// a new transaction; the connector still reports the open OCPP transaction
	// until unplug. User-forced mode changes bypass this gate so an explicit
	// click still gets a RemoteStartTransaction attempt.
	if status == "SuspendedEV" && !forced {
		s.log.Debug("car suspended charging, waiting for unplug", "cpID", cpID, "txnID", txnID, "mode", mode)
		return
	}

	suspendedEVOverride := status == "SuspendedEV" && forced

	switch mode {
	case "off":
		if hasTransaction {
			s.offFallbackStop(cpID, txnID, status)
		}
	case "force":
		if pluggedIn && !hasTransaction {
			if !s.startAllowedByPlugCheck(cpID, "force") {
				return
			}
			_ = s.sendStartForced(cpID, "force", suspendedEVOverride) // logged and recorded inside
		}
	default: // "schedule"
		// After a stop, Zappi parks in Finishing until re-plug. If the plan
		// (e.g. a new manual window) wants charging, try to get out of it.
		if status == "Finishing" && !hasTransaction {
			if IsChargeTime(sched) {
				s.recoverFinishing(cpID)
			} else {
				s.finishingStartPending = false
			}
			return
		}
		s.finishingStartPending = false
		if !pluggedIn {
			s.setPausedTxn(0)
			return
		}

		shouldCharge := IsChargeTime(sched)

		switch {
		case shouldCharge && !hasTransaction:
			if !s.startAllowedByPlugCheck(cpID, "schedule") {
				return
			}
			_ = s.sendStartForced(cpID, "schedule", suspendedEVOverride) // logged and recorded inside
		case !shouldCharge && !hasTransaction:
			s.eagerStart(cpID, status)
		case !shouldCharge && hasTransaction:
			s.idleTransaction(cpID, txnID, status, sched)
		default: // charging time, transaction open
			if s.pausedTxn() == txnID {
				s.setPausedTxn(0)
				s.events.Info(events.ActionControlCharging,
					map[string]any{"mode": "schedule", "cpID": cpID, "txnID": txnID, "status": status},
					map[string]any{"action": "resume"},
				)
			}
			s.watchSuspendedEVSE(cpID, txnID, status)
		}
	}
}

// startAllowedByPlugCheck applies the Renault plug check before a
// RemoteStart. While the car has not confirmed, it asks for a fresh reading
// and reports the wait (logged once per reason, shown in the UI).
func (s *Scheduler) startAllowedByPlugCheck(cpID, mode string) bool {
	blocked, reason := s.isVehiclePlugBlocked()
	s.mu.Lock()
	changed := s.plugWait != reason
	s.plugWait = reason
	s.mu.Unlock()
	if !blocked {
		return true
	}
	s.requestPlugConfirmation()
	if changed {
		s.log.Warn("start waits for the car to confirm it is plugged in", "cpID", cpID, "mode", mode, "reason", reason)
		s.events.Warn(events.ActionControlCharging,
			map[string]any{"mode": mode, "cpID": cpID, "plugStatus": s.store.GetDefault("vehicle.plug_status", "")},
			map[string]any{"blocked": "vehicle_plug_check", "reason": reason},
		)
	}
	return false
}

// eagerStart opens a paused session at plug-in (setting
// scheduler.eager_session): once the hold is accepted, RemoteStart. The
// charger then resumes by itself when the hold expires at the planned start,
// and MeterValues report Current.Offered while paused. Without a confirmed
// hold nothing is started (the planned start sends RemoteStart as before).
func (s *Scheduler) eagerStart(cpID, status string) {
	if status != "Preparing" || !s.store.GetBool("scheduler.eager_session", false) {
		return
	}
	if s.eagerTries >= maxEagerTries {
		return
	}
	ip := s.installed()
	if ip.State != "plan" || ip.WrittenAt.IsZero() || ip.limitAt(timeNow()) != 0 {
		return // hold not confirmed: never open an unrestricted session
	}
	if !s.startAllowedByPlugCheck(cpID, "schedule") {
		return
	}
	if err := s.sendStartForced(cpID, "eager", false); err != nil && errors.Is(err, errStartCooldown) {
		return
	}
	s.eagerTries++
}

// offFallbackStop ends a session in Off only when the hold did not take: the
// car is still drawing power offStopGrace after Off was applied.
func (s *Scheduler) offFallbackStop(cpID string, txnID int, status string) {
	now := timeNow()
	if s.offSince.IsZero() {
		s.offSince = now
	}
	if now.Sub(s.offSince) < offStopGrace {
		return
	}
	tel := s.charger.Telemetry(cpID, 1)
	drawing := status == "Charging"
	if tel.powerFresh(now) {
		drawing = tel.PowerW >= 500
	}
	if !drawing {
		return
	}
	s.sendStopReason(cpID, txnID, "off", "hold_not_effective")
}

// idleTransaction handles an open transaction outside any planned period.
// The transaction always stays open: the profile's 0 W hold pauses it
// (SuspendedEVSE) and its expiry resumes it at the next planned start. If
// the hold is not on the charger yet, the car keeps charging a little rather
// than being stranded in Finishing by a RemoteStop.
func (s *Scheduler) idleTransaction(cpID string, txnID int, status string, sched *Schedule) {
	soc := s.store.GetFloat("scheduler.current_soc", 0)
	if s.profilePausesNow() {
		if s.pausedTxn() != txnID {
			s.setPausedTxn(txnID)
			why := "plan_gap"
			if !hasFutureCharge(sched) {
				why = "hold"
			}
			s.log.Info("transaction kept open, paused by profile", "txn", txnID, "why", why)
			s.events.Info(events.ActionControlCharging,
				map[string]any{"mode": "schedule", "cpID": cpID, "txnID": txnID, "status": status, "soc": soc},
				map[string]any{"action": "pause", "why": why},
			)
		}
		return
	}
	if s.holdLogged != txnID {
		s.holdLogged = txnID
		why := "charger_idle_profile_pending"
		if status == "Charging" {
			why = "charging_profile_pending"
		}
		s.log.Info("transaction kept open, profile not yet in sync", "txn", txnID, "status", status)
		s.events.Info(events.ActionControlCharging,
			map[string]any{"mode": "schedule", "cpID": cpID, "txnID": txnID, "status": status, "soc": soc},
			map[string]any{"action": "keep_open", "why": why},
		)
	}
}

func (s *Scheduler) pausedTxn() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.pausedTxnID
}

func (s *Scheduler) setPausedTxn(id int) {
	s.mu.Lock()
	s.pausedTxnID = id
	s.mu.Unlock()
}

// watchSuspendedEVSE checks, by effect, that the charger follows the profile
// inside a charge window: if the EVSE holds power back (fresh
// Current.Offered below 6 A; the status string alone can be stale) for
// suspendedEVSEGrace after the last write, the belief is reset so the next
// pass rewrites the window profile. Re-arms every 15 minutes; after the
// second miss the UI shows that the charger needs attention.
func (s *Scheduler) watchSuspendedEVSE(cpID string, txnID int, status string) {
	now := timeNow()
	if !s.evseHolds(cpID, status, now) {
		s.mu.RLock()
		att := s.attention
		s.mu.RUnlock()
		if s.evseSuspendedSince.IsZero() && att == "" {
			return
		}
		s.evseSuspendedSince = time.Time{}
		s.evseMisses = 0
		s.mu.Lock()
		s.attention = ""
		s.mu.Unlock()
		return
	}
	if s.evseSuspendedSince.IsZero() {
		s.evseSuspendedSince = now
		return
	}
	last := s.installed().WrittenAt
	if now.Sub(s.evseSuspendedSince) < suspendedEVSEGrace || now.Sub(last) < suspendedEVSEGrace {
		return
	}
	s.evseSuspendedSince = now.Add(15*time.Minute - suspendedEVSEGrace) // re-arm in 15 min
	s.evseMisses++
	if s.evseMisses >= 2 {
		s.mu.Lock()
		s.attention = "charger_not_following"
		s.mu.Unlock()
	}
	s.log.Warn("charger holds power during a planned charge period, re-sending profile", "txn", txnID, "misses", s.evseMisses)
	s.events.Warn(events.ActionVerifyEffect,
		map[string]any{"mode": "schedule", "cpID": cpID, "txnID": txnID, "status": status},
		map[string]any{"action": "resync_profile", "reason": "evse_holds_in_charge_period", "misses": s.evseMisses},
	)
	s.setInstalled(installedProfile{}) // unknown: rewrite (still budgeted)
	s.applyProfile("schedule", s.currentSchedule())
}

func (s *Scheduler) currentSchedule() *Schedule {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.current
}

// sendStartForced sends RemoteStartTransaction without waiting for the
// answer. It returns errStartCooldown when one was sent recently (nothing is
// sent); otherwise nil, and then (optional) receives the outcome.
func (s *Scheduler) sendStartForced(cpID, mode string, suspendedEVOverride bool, then ...func(error)) error {
	if !s.lastStartSent.IsZero() && time.Since(s.lastStartSent) < remoteCmdCooldown {
		s.log.Debug("remote start already sent, waiting for cloud proxy",
			"sentAgo", time.Since(s.lastStartSent).Round(time.Second))
		return errStartCooldown
	}
	idTag := s.store.GetDefault("zappi.id_tag", "grosz")
	s.log.Info("starting charge", "cpID", cpID, "mode", mode, "suspendedEVOverride", suspendedEVOverride)
	s.lastStartSent = time.Now()
	s.runOp(func() error { return s.charger.RemoteStartTransaction(cpID, idTag, 1) }, func(err error) {
		if err != nil {
			s.log.Warn("failed to start charge", "err", err)
		}
		// The "start" chart marker comes from the meter (power rising), not
		// from here: a session may open paused.
		result := resultFromErr(err, "start")
		if suspendedEVOverride {
			result["suspendedEVOverride"] = true
		}
		emitControlCharging(s, err, map[string]any{"mode": mode, "cpID": cpID}, result)
		for _, fn := range then {
			fn(err)
		}
	})
	return nil
}

// sendStopReason sends RemoteStopTransaction without waiting for the answer.
func (s *Scheduler) sendStopReason(cpID string, txnID int, mode, reason string) {
	if !s.lastStopSent.IsZero() && time.Since(s.lastStopSent) < remoteCmdCooldown {
		s.log.Debug("remote stop already sent, waiting for cloud proxy",
			"sentAgo", time.Since(s.lastStopSent).Round(time.Second))
		return
	}
	s.log.Info("stopping charge", "cpID", cpID, "mode", mode, "txn", txnID)
	s.lastStopSent = time.Now()
	s.runOp(func() error { return s.charger.RemoteStopTransaction(cpID, txnID) }, func(err error) {
		if err != nil {
			s.log.Warn("failed to stop charge", "err", err)
		}
		// "stop" chart marker is emitted by the OCPP handler when the
		// resulting StopTransaction arrives.
		result := resultFromErr(err, "stop")
		if reason != "" {
			result["reason"] = reason
		}
		emitControlCharging(s, err, map[string]any{"mode": mode, "cpID": cpID, "txnID": txnID}, result)
	})
}

// emitControlCharging chooses Info or Warn for the controlCharging action
// based on whether the underlying RemoteStart/Stop call returned an error.
func emitControlCharging(s *Scheduler, err error, input, result map[string]any) {
	if err != nil {
		s.events.Warn(events.ActionControlCharging, input, result)
		return
	}
	s.events.Info(events.ActionControlCharging, input, result)
}

func (s *Scheduler) recompute() {
	s.mu.RLock()
	prev := s.current
	s.mu.RUnlock()

	s.detectMissedPeriods(prev)

	in := s.planInput(prev)
	sched, mode := Plan(in)

	// Keep slot (day) cancellations: drop that day's automatic periods, but
	// a manual window the user added afterwards still applies.
	if sched != nil && prev != nil {
		cancelled := map[string]bool{}
		for _, slot := range prev.Slots {
			if slot.Cancelled {
				cancelled[slot.Date] = true
			}
		}
		for i, slot := range sched.Slots {
			if !cancelled[slot.Date] {
				continue
			}
			var manual []SchedulePeriod
			for _, p := range slot.Periods {
				if p.IsForce() {
					manual = append(manual, p)
				}
			}
			if len(manual) > 0 {
				sched.Slots[i].Periods = manual
				recalcSlotTotals(&sched.Slots[i])
			} else {
				sched.Slots[i].Cancelled = true
			}
		}
		recalcScheduleTotals(sched)
	}

	s.recordPlanHistory(sched)

	key, text := skipText(mode)
	s.mu.Lock()
	s.current = sched
	s.planMode = mode
	if sched == nil || mode == ModePaused {
		s.skipReason, s.skipReasonKey, s.skipParams = text, key, nil
	} else {
		s.skipReason, s.skipReasonKey, s.skipParams = "", "", nil
	}
	s.mu.Unlock()

	result := map[string]any{"mode": mode}
	if sched != nil {
		result["cost"] = sched.Cost
		result["energy"] = sched.Energy
		result["periods"] = len(sched.ActivePeriods())
		result["target"] = sched.Target
		result["needKwh"] = sched.NeedKWh
		if sched.Sticky {
			result["sticky"] = true
		}
		if sched.Committed {
			result["committedWindow"] = true
		}
	}
	// Log and persist only when the plan changed: most recomputes (status
	// notifications, SoC polls) produce the same plan.
	digest := planDigest(sched, mode)
	s.mu.Lock()
	unchanged := digest == s.lastPlanDigest
	s.lastPlanDigest = digest
	s.mu.Unlock()
	if unchanged {
		s.log.Debug("plan unchanged", "mode", mode, "soc", in.SoC)
		s.applyProfile("schedule", sched)
		s.fireOnRecompute()
		return
	}
	s.log.Info("plan computed", "mode", mode, "soc", in.SoC, "result", result)
	s.events.Info(events.ActionRecompute,
		map[string]any{
			"soc": in.SoC, "carLimit": in.CarLimit, "normalTarget": in.NormalTarget,
			"plugged": in.PluggedNow, "rates": len(in.Rates), "forces": len(in.Forces),
			"blocks": len(in.Blocks), "dailyKwh": math.Round(in.DailyKWh*10) / 10,
			"plugPattern": len(in.PlugPattern) > 0, "paused": in.Paused,
		},
		result,
	)

	s.applyProfile("schedule", sched)
	s.saveCurrent()
	s.fireOnRecompute()
}

// planHistoryRetention is how long started windows are kept for the chart.
const planHistoryRetention = 15 * 24 * time.Hour

// recordPlanHistory keeps the windows the plan holds once they have started,
// so the price chart can show what was planned on past days. A window that
// disappears from the plan while running (deleted or blocked) ends "now".
func (s *Scheduler) recordPlanHistory(sched *Schedule) {
	now := timeNow()
	var running []time.Time
	for _, p := range sched.ActivePeriods() {
		if p.Power <= 0 || p.Start.After(now) || !p.End.After(p.Start) {
			continue
		}
		if p.End.After(now) {
			running = append(running, p.Start)
		}
		created, err := s.store.RecordPlannedWindow(store.PlannedWindow{
			Start: p.Start, End: p.End, Power: p.Power, Source: p.Source, Reason: p.Reason,
		})
		if err != nil {
			s.log.Warn("failed to record planned window", "err", err)
			continue
		}
		if created {
			s.events.Info(events.ActionRecordPlanWindow,
				map[string]any{"start": p.Start, "end": p.End, "source": p.Source, "reason": p.Reason},
				map[string]any{"recorded": true})
		}
	}
	if n, err := s.store.TrimPlannedWindows(now, running); err != nil {
		s.log.Warn("failed to trim planned windows", "err", err)
	} else if n > 0 {
		s.events.Info(events.ActionRecordPlanWindow,
			map[string]any{"at": now}, map[string]any{"trimmed": n})
	}
	_ = s.store.PurgePlanHistory(now.Add(-planHistoryRetention))
}

// planDigest identifies what a plan asks the charger to do.
func planDigest(sched *Schedule, mode string) string {
	var b strings.Builder
	b.WriteString(mode)
	if sched != nil {
		fmt.Fprintf(&b, "|%.0f|%.1f", sched.Target, sched.NeedKWh)
		for _, slot := range sched.Slots {
			fmt.Fprintf(&b, "|%s:%v", slot.Date, slot.Cancelled)
			for _, p := range slot.Periods {
				fmt.Fprintf(&b, ";%d-%d:%.0f:%s:%s:%.0f", p.Start.Unix(), p.End.Unix(), p.Power, p.Source, p.Reason, p.FillSoC)
			}
		}
	}
	return b.String()
}

// skipText maps a planner mode with an empty plan to the UI's skip-reason
// key and an English fallback text.
func skipText(mode string) (key, text string) {
	switch mode {
	case ModeFull:
		return "target_reached", "target reached"
	case ModePaused:
		return "user_cancelled", "automatic scheduling paused"
	case ModeNoRates:
		return "no_rates", "no price data"
	case ModeWait:
		return "waiting_cheaper", "waiting for cheaper hours"
	}
	return "no_affordable_rates", "no suitable hours"
}

// recalcScheduleTotals recomputes Cost/Energy/Deadline over non-cancelled slots.
func recalcScheduleTotals(sched *Schedule) {
	var cost, energy float64
	for _, slot := range sched.Slots {
		if slot.Cancelled {
			continue
		}
		cost += slot.Cost
		energy += slot.Energy
		if slot.Deadline.After(sched.Deadline) {
			sched.Deadline = slot.Deadline
		}
	}
	sched.Cost = math.Round(cost*100) / 100
	sched.Energy = math.Round(energy*100) / 100
}

// planInput gathers the planner inputs from settings, live state and history.
func (s *Scheduler) planInput(prev *Schedule) PlanInput {
	st := s.store
	now := timeNow()
	loc := time.Local
	if tz := st.GetDefault("display.timezone", ""); tz != "" {
		if l, err := time.LoadLocation(tz); err == nil {
			loc = l
		}
	}

	rates, err := s.tariff.Rates()
	if err != nil {
		s.log.Debug("no rates for scheduling", "err", err)
	}
	_ = st.PurgeOldOverrides(now.Add(-7 * 24 * time.Hour))
	overrides, _ := st.LoadOverrides(now)
	forces, blocks := splitOverrides(overrides)
	power := st.GetFloat("charger.max_power", 11000)
	for i := range forces {
		forces[i].PowerW = power
	}

	dh, dm := parseHHMM(st.GetDefault("scheduler.departure_time", "07:00"), 7, 0)

	plugged, plugUnknown := false, false
	if cpID := st.GetDefault("zappi.charge_box_id", ""); cpID != "" {
		status, _, connected := s.charger.ConnectorStatus(cpID, 1)
		plugged = connected && (isPluggedIn(status) || status == "Finishing")
		plugUnknown = !connected
	}

	pattern, days, err := st.PlugPattern(now.Add(-28*24*time.Hour), now, loc)
	if err != nil || days < 7 {
		pattern = nil // too little history: don't restrict hours
	}

	var tripReady time.Time
	if v := st.GetDefault(settingTripReadyBy, ""); v != "" {
		tripReady, _ = time.Parse(time.RFC3339, v)
	}

	return PlanInput{
		Now:            now,
		Loc:            loc,
		Rates:          rates,
		SoC:            st.GetFloat("scheduler.current_soc", 0),
		SoCUnknown:     st.GetFloat("scheduler.current_soc", 0) <= 0 && st.GetDefault("vehicle.battery_timestamp", "") == "",
		BatteryKWh:     st.GetFloat("scheduler.battery_capacity", 52),
		Efficiency:     chargeEfficiency,
		PowerW:         power,
		NormalTarget:   s.normalTarget(),
		CarLimit:       st.GetFloat("vehicle.soc_target", 0),
		FillRaised:     st.GetDefault(settingFillRaisedFrom, "") != "",
		TripReadyBy:    tripReady,
		Floor:          st.GetFloat("scheduler.min_soc", 15),
		Safe:           st.GetFloat("scheduler.safe_soc", 50),
		DepartureH:     dh,
		DepartureM:     dm,
		MaxPrice:       st.GetFloat("scheduler.max_price", 0),
		CheapFillPrice: st.GetFloat("scheduler.cheap_fill_price", 0.45),
		CheapFillSoC:   st.GetFloat("scheduler.cheap_fill_soc", 100),
		PluggedNow:     plugged,
		PlugUnknown:    plugUnknown,
		PlugPattern:    pattern,
		DailyKWh:       s.dailyKWh(now),
		Forces:         forces,
		Blocks:         blocks,
		Paused:         st.GetBool("scheduler.paused", false),
		Prev:           prev,
	}
}

// chargeEfficiency is battery kWh gained per wall kWh (measured ~0.91 from
// SoC rise vs metered energy, Apr-Nov 2026).
const chargeEfficiency = 0.9

// dailyKWh estimates battery energy used per day: average km/day over the
// last 14 days times the 30-day kWh/100km (wall based, converted). Falls
// back to 6 kWh/day when there is not enough data.
func (s *Scheduler) dailyKWh(now time.Time) float64 {
	km, err := s.store.OdometerDelta(now.Add(-14*24*time.Hour), now)
	if err != nil || km <= 0 {
		return 6
	}
	energy, dist, ok, _ := s.store.ConsumptionWindow(now)
	per100 := 17.0 // wall kWh/100km fallback
	if ok && dist > 0 {
		per100 = energy / dist * 100
	}
	return km / 14 * per100 / 100 * chargeEfficiency
}

// parseHHMM parses "HH:MM", returning the defaults on error.
func parseHHMM(v string, defH, defM int) (int, int) {
	t, err := time.Parse("15:04", v)
	if err != nil {
		return defH, defM
	}
	return t.Hour(), t.Minute()
}

// EffectiveTargetSoC returns the charge limit (target state of charge, %) to aim
// for: the live value read from the car (vehicle.soc_target) when available,
// otherwise the local scheduler.target_soc setting, which acts as a fallback
// when the Renault API doesn't provide one (older models, transient failures).
func EffectiveTargetSoC(st *store.Store) float64 {
	if v := st.GetFloat("vehicle.soc_target", 0); v > 0 {
		return v
	}
	return st.GetFloat("scheduler.target_soc", 0)
}

func resultFromErr(err error, action string) map[string]any {
	if err != nil {
		return map[string]any{"action": action, "error": err.Error()}
	}
	return map[string]any{"action": action}
}
