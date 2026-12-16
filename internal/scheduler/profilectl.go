package scheduler

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/lorenzodonini/ocpp-go/ocpp1.6/types"

	"github.com/consi/grosz/internal/events"
)

// The charger only ever holds what matters right now (see the 2026-12-16
// investigation): the myenergi cloud refuses every profile with a 0 W period
// before a charge period ("InternalError - Not enough slots"), and accepts
// [0] and [P, 0] reliably. So grosz never sends future charge windows:
//
//   - a window is active: [P from the top of the hour, 0 W from its end],
//     valid until the next planned start;
//   - nothing should charge now: [0 W], valid until the next planned start.
//
// The Zappi follows the stored profile on its own: it pauses at the end of
// P and resumes the moment validTo passes. So the hold expiring at the next
// start makes the charger resume there by itself, and one write per window
// is enough. Editing anything after the next start costs no write.
//
// A write happens only when the profile on the charger would behave
// differently from the profile wanted now, and only profileWriteLead before
// that moment. Writes are budgeted; user actions get their own share.
const (
	profileWriteBudget      = 6                // all writes per rolling window (Zappi: 24 slot writes / 60 min)
	profileAutoBudget       = 3                // plan-driven writes; the rest is kept for user actions
	profileWriteWindow      = 60 * time.Minute //
	profileUrgentSpacing    = 2 * time.Minute  // automatic writes that matter now
	profileWriteSpacing     = 10 * time.Minute // automatic writes that matter later
	profileNoReplyRetry     = 2 * time.Minute  // no answer: outcome unknown, retry soon
	profileTransportBackoff = 2 * time.Minute  // not delivered (no client): retry soon, nothing counted
	profileWriteLead        = 30 * time.Minute // write this long before the charger would act wrongly
	profileHoldValidity     = 48 * time.Hour   // longest hold / tail
	forceWindow             = 24 * time.Hour   // Force encodes P for this long, renewed before it ends
	minHold                 = 2 * time.Minute  // a pause shorter than this is not worth a write
	userPriority            = 2 * time.Minute  // after a user action its writes skip spacing/backoff
	urgentWithin            = 2 * time.Minute  // a divergence this close counts as "now"

	settingProfileInstalled = "scheduler.profile_installed"     // JSON installedProfile
	settingProfileWrites    = "scheduler.profile_writes"        // "unix" or "unix:u" (user), comma separated
	settingProfileBackoff   = "scheduler.profile_backoff_until" // unix seconds
	settingProfileFailures  = "scheduler.profile_failures"
	settingProfileHashOld   = "scheduler.profile_hash" // pre-lazy-write key, dropped on start
	settingProfileSchema    = "scheduler.profile_schema"
	profileSchema           = "2"
)

// profileRefusedBackoff is the retry delay after consecutive refusals.
var profileRefusedBackoff = []time.Duration{time.Minute, 2 * time.Minute, 5 * time.Minute, 10 * time.Minute}

func refusedBackoff(failures int) time.Duration {
	i := failures - 1
	if i < 0 {
		i = 0
	}
	if i >= len(profileRefusedBackoff) {
		i = len(profileRefusedBackoff) - 1
	}
	return profileRefusedBackoff[i]
}

// unlimited is the limit of a charger without an active profile.
const unlimited = -1.0

// chargeBlock is a contiguous run of active periods with the same power.
type chargeBlock struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
	Power float64   `json:"power"`
}

// futureBlocks consolidates the schedule's active periods that end after now
// into contiguous same-power blocks, ordered by start.
func futureBlocks(sched *Schedule, now time.Time) []chargeBlock {
	var periods []SchedulePeriod
	for _, p := range sched.ActivePeriods() {
		if p.Power > 0 && p.End.After(now) {
			periods = append(periods, p)
		}
	}
	sort.SliceStable(periods, func(i, j int) bool { return periods[i].Start.Before(periods[j].Start) })
	var out []chargeBlock
	for _, p := range periods {
		if n := len(out); n > 0 && !p.Start.After(out[n-1].End) && p.Power == out[n-1].Power {
			if p.End.After(out[n-1].End) {
				out[n-1].End = p.End
			}
			continue
		}
		out = append(out, chargeBlock{Start: p.Start, End: p.End, Power: p.Power})
	}
	return out
}

// planWindows merges the plan's future blocks into charge windows; gaps
// shorter than minHold are bridged (a pause that short is not worth a write).
func planWindows(sched *Schedule, now time.Time) []chargeBlock {
	var out []chargeBlock
	for _, b := range futureBlocks(sched, now) {
		if n := len(out); n > 0 && b.Start.Sub(out[n-1].End) < minHold {
			if b.End.After(out[n-1].End) {
				out[n-1].End = b.End
			}
			if b.Power > out[n-1].Power {
				out[n-1].Power = b.Power
			}
			continue
		}
		out = append(out, b)
	}
	return out
}

// blocksLimitAt is the plan's limit at t: block power inside a block, else 0.
func blocksLimitAt(blocks []chargeBlock, t time.Time) float64 {
	for _, b := range blocks {
		if !t.Before(b.Start) && t.Before(b.End) {
			return b.Power
		}
	}
	return 0
}

// hasFutureCharge reports whether the schedule has any active charging period
// that starts after now.
func hasFutureCharge(sched *Schedule) bool {
	now := timeNow()
	for _, p := range sched.ActivePeriods() {
		if p.Power > 0 && p.Start.After(now) {
			return true
		}
	}
	return false
}

// installedProfile is grosz's record of what the charger holds (and, built by
// wantedProfile, of what it should hold).
type installedProfile struct {
	// State: "plan" (our TxDefaultProfile), "none" (no active profile:
	// unlimited), "" (unknown: never written, charger rebooted, no reply,
	// or written from the OCPP console).
	State  string        `json:"state"`
	From   time.Time     `json:"from,omitempty"`
	To     time.Time     `json:"to,omitempty"`
	Blocks []chargeBlock `json:"blocks,omitempty"` // at most one, starting at From
	// WrittenAt is when the charger accepted it (zero for a wanted profile).
	WrittenAt time.Time `json:"writtenAt,omitempty"`
}

// limitAt is the power the installed profile allows at t.
func (p installedProfile) limitAt(t time.Time) float64 {
	if p.State != "plan" || t.Before(p.From) || !t.Before(p.To) {
		return unlimited
	}
	return blocksLimitAt(p.Blocks, t)
}

// allowsAt reports whether the profile lets the car charge at t.
func (p installedProfile) allowsAt(t time.Time) bool { return p.limitAt(t) != 0 }

// sameLimit: what matters to the car is charge or pause. Any positive limit
// and "no profile" both mean charge (the charger runs at full power without
// a profile), so they are equivalent.
func sameLimit(a, b float64) bool {
	if a == 0 || b == 0 {
		return a == b
	}
	return true
}

// desired is what the charger should do from now on.
type desired struct {
	Allow     bool      `json:"allow"`
	AllowEnd  time.Time `json:"allowEnd,omitempty"`  // end of the active window
	NextStart time.Time `json:"nextStart,omitempty"` // next planned start (zero: none)
	PowerW    float64   `json:"powerW,omitempty"`
	Source    string    `json:"source"` // schedule | force | off
}

// deriveDesired maps mode + plan onto the charger's next behaviour.
func deriveDesired(mode string, sched *Schedule, powerW float64, now time.Time) desired {
	switch mode {
	case "off":
		return desired{Source: "off"}
	case "force":
		return desired{Allow: true, AllowEnd: now.Add(forceWindow), PowerW: powerW, Source: "force"}
	}
	d := desired{Source: "schedule"}
	wins := planWindows(sched, now)
	for i, w := range wins {
		if w.Start.Sub(now) < minHold { // active now (or about to start)
			d.Allow, d.AllowEnd, d.PowerW = true, w.End, w.Power
			if i+1 < len(wins) {
				d.NextStart = wins[i+1].Start
			}
			return d
		}
		d.NextStart = w.Start
		return d
	}
	return d
}

// wantedProfile is the only profile grosz sends for d: [P, 0] or [0].
func wantedProfile(d desired, now time.Time) installedProfile {
	anchor := now.Truncate(time.Hour)
	if d.Allow {
		to := d.AllowEnd.Add(profileHoldValidity)
		if d.Source == "force" {
			to = d.AllowEnd.Add(time.Minute) // then no profile: also "charge"
		}
		if !d.NextStart.IsZero() {
			to = d.NextStart
		}
		return installedProfile{State: "plan", From: anchor, To: to,
			Blocks: []chargeBlock{{Start: anchor, End: d.AllowEnd, Power: d.PowerW}}}
	}
	to := now.Add(profileHoldValidity)
	if !d.NextStart.IsZero() && d.NextStart.Before(to) {
		to = d.NextStart
	}
	return installedProfile{State: "plan", From: anchor, To: to}
}

// divergence returns the first moment from now on where the installed
// profile would make the charger behave differently from want (charge vs
// pause). ok=false: they agree throughout.
func divergence(ip, want installedProfile, now time.Time) (time.Time, bool) {
	if ip.State == "" {
		return now, true
	}
	points := []time.Time{now}
	add := func(t time.Time) {
		if t.After(now) {
			points = append(points, t)
		}
	}
	for _, p := range []installedProfile{ip, want} {
		if p.State != "plan" {
			continue
		}
		add(p.From)
		add(p.To)
		for _, b := range p.Blocks {
			add(b.Start)
			add(b.End)
		}
	}
	sort.Slice(points, func(i, j int) bool { return points[i].Before(points[j]) })
	for _, t := range points {
		if !sameLimit(ip.limitAt(t), want.limitAt(t)) {
			return t, true
		}
	}
	return time.Time{}, false
}

var errProfileShape = errors.New("profile shape not allowed")

// buildProfile encodes want as one absolute TxDefaultProfile. Only [0] and
// [P, 0] (P at startPeriod 0) are allowed: anything else is refused by the
// myenergi cloud and must never be sent.
func buildProfile(want installedProfile) (*types.ChargingProfile, error) {
	if want.State != "plan" || len(want.Blocks) > 1 {
		return nil, errProfileShape
	}
	var periods []types.ChargingSchedulePeriod
	if len(want.Blocks) == 1 {
		b := want.Blocks[0]
		if !b.Start.Equal(want.From) || b.Power <= 0 || !b.End.After(b.Start) {
			return nil, errProfileShape
		}
		periods = append(periods,
			types.ChargingSchedulePeriod{StartPeriod: 0, Limit: b.Power},
			types.ChargingSchedulePeriod{StartPeriod: int(b.End.Sub(want.From).Seconds()), Limit: 0})
	} else {
		periods = append(periods, types.ChargingSchedulePeriod{StartPeriod: 0, Limit: 0})
	}
	return &types.ChargingProfile{
		ChargingProfileId:      1,
		StackLevel:             0,
		ChargingProfilePurpose: types.ChargingProfilePurposeTxDefaultProfile,
		ChargingProfileKind:    types.ChargingProfileKindAbsolute,
		ValidFrom:              types.NewDateTime(want.From),
		ValidTo:                types.NewDateTime(want.To),
		ChargingSchedule: &types.ChargingSchedule{
			ChargingRateUnit:       types.ChargingRateUnitWatts,
			ChargingSchedulePeriod: periods,
			StartSchedule:          types.NewDateTime(want.From),
		},
	}, nil
}

// BuildPlanProfile returns the profile grosz would send now for sched in
// schedule mode (debug / tests).
func BuildPlanProfile(sched *Schedule, powerW float64) *types.ChargingProfile {
	now := timeNow()
	p, err := buildProfile(wantedProfile(deriveDesired("schedule", sched, powerW, now), now))
	if err != nil {
		return nil
	}
	return p
}

// --- installed-profile bookkeeping ---

func (s *Scheduler) installed() installedProfile {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.installedProf
}

func (s *Scheduler) setInstalled(ip installedProfile) {
	s.mu.Lock()
	s.installedProf = ip
	s.mu.Unlock()
	if ip.State == "" {
		_ = s.store.Set(settingProfileInstalled, "")
		return
	}
	if b, err := json.Marshal(ip); err == nil {
		_ = s.store.Set(settingProfileInstalled, string(b))
	}
}

// loadProfileState restores the installed profile, write log and backoff.
// Records from before schema 2 are migrated: "none" came from a Clear that
// does not release a held session, and multi-block or leading-gap records
// describe shapes the charger never accepted, so both become unknown; the
// old 60 min backoff is dropped.
func (s *Scheduler) loadProfileState() {
	var ip installedProfile
	if raw := s.store.GetDefault(settingProfileInstalled, ""); raw != "" {
		_ = json.Unmarshal([]byte(raw), &ip)
	}
	if s.store.GetDefault(settingProfileSchema, "") != profileSchema {
		was := ip.State
		valid := ip.State == "plan" && len(ip.Blocks) <= 1 &&
			(len(ip.Blocks) == 0 || ip.Blocks[0].Start.Equal(ip.From))
		if !valid {
			ip = installedProfile{}
			_ = s.store.Set(settingProfileInstalled, "")
		}
		_ = s.store.Set(settingProfileBackoff, "")
		_ = s.store.Set(settingProfileFailures, "0")
		_ = s.store.Set(settingProfileSchema, profileSchema)
		s.events.Info(events.ActionProfileMigrate, map[string]any{"was": was},
			map[string]any{"state": ip.State, "schema": profileSchema})
	}
	s.installedProf = ip
	if sec, err := strconv.ParseInt(s.store.GetDefault(settingProfileBackoff, ""), 10, 64); err == nil {
		s.profileBackoffUntil = time.Unix(sec, 0)
	}
	s.profileFailures = int(s.store.GetFloat(settingProfileFailures, 0))
	_ = s.store.Set(settingProfileHashOld, "")
}

type profileWrite struct {
	at   time.Time
	user bool
}

// recentProfileWrites returns write attempts inside the budget window,
// loaded from the store so restarts and deploys can't reset the budget.
func (s *Scheduler) recentProfileWrites(now time.Time) []profileWrite {
	var out []profileWrite
	for _, f := range strings.Split(s.store.GetDefault(settingProfileWrites, ""), ",") {
		f = strings.TrimSpace(f)
		user := strings.HasSuffix(f, ":u")
		sec, err := strconv.ParseInt(strings.TrimSuffix(f, ":u"), 10, 64)
		if err != nil {
			continue
		}
		if t := time.Unix(sec, 0); now.Sub(t) < profileWriteWindow {
			out = append(out, profileWrite{at: t, user: user})
		}
	}
	return out
}

func (s *Scheduler) recordProfileWrite(now time.Time, user bool) {
	writes := append(s.recentProfileWrites(now), profileWrite{at: now, user: user})
	parts := make([]string, len(writes))
	for i, w := range writes {
		parts[i] = strconv.FormatInt(w.at.Unix(), 10)
		if w.user {
			parts[i] += ":u"
		}
	}
	_ = s.store.Set(settingProfileWrites, strings.Join(parts, ","))
}

// profileWriteAllowed checks budget, backoff and spacing. User writes only
// face the hard budget. reason is "" when allowed; next is when it could be.
func (s *Scheduler) profileWriteAllowed(now time.Time, urgent, user bool) (bool, string, time.Time) {
	writes := s.recentProfileWrites(now)
	if len(writes) >= profileWriteBudget {
		return false, "budget", writes[0].at.Add(profileWriteWindow)
	}
	if user {
		return true, "", time.Time{}
	}
	s.mu.RLock()
	backoff := s.profileBackoffUntil
	s.mu.RUnlock()
	if now.Before(backoff) {
		return false, "backoff", backoff
	}
	var auto []profileWrite
	for _, w := range writes {
		if !w.user {
			auto = append(auto, w)
		}
	}
	if len(auto) >= profileAutoBudget {
		return false, "budget", auto[0].at.Add(profileWriteWindow)
	}
	spacing := profileWriteSpacing
	if urgent {
		spacing = profileUrgentSpacing
	}
	if n := len(writes); n > 0 && now.Sub(writes[n-1].at) < spacing {
		return false, "spacing", writes[n-1].at.Add(spacing)
	}
	return true, "", time.Time{}
}

// notDelivered reports errors where the request never reached the charger
// (no websocket client), so it costs no Zappi quota.
func notDelivered(err error) bool {
	return err != nil && strings.HasPrefix(err.Error(), "send ")
}

// noReply reports a request without an answer: it may still have been sent
// and applied (ocpp-go queues one request at a time and the timer starts at
// enqueue), so the outcome is unknown, not a refusal.
func noReply(err error) bool {
	return err != nil && strings.HasPrefix(err.Error(), "timeout waiting for")
}

// profileOp is the last profile write, for the UI and the log.
type profileOp struct {
	Kind    string    `json:"kind"` // hold | window
	Source  string    `json:"source"`
	User    bool      `json:"user"`
	At      time.Time `json:"at"`
	Outcome string    `json:"outcome"` // sending | accepted | refused | noReply | notSent
	Error   string    `json:"error,omitempty"`
	Periods int       `json:"periods"`
	ValidTo time.Time `json:"validTo"`
}

// profileWriteDone does the accounting for one SetChargingProfile attempt.
func (s *Scheduler) profileWriteDone(cpID string, op profileOp, err error, now time.Time, rec installedProfile) {
	switch {
	case notDelivered(err):
		op.Outcome = "notSent"
		s.mu.Lock()
		s.profileBackoffUntil = now.Add(profileTransportBackoff)
		s.lastProfileOp = &op
		s.mu.Unlock()
		op.Error = err.Error()
		s.log.Warn("profile write not delivered", "op", op.Kind, "err", err)
		s.events.Warn(events.ActionApplyProfile, map[string]any{"cpID": cpID, "op": op.Kind},
			map[string]any{"error": err.Error(), "delivered": false})
		return
	case noReply(err):
		s.recordProfileWrite(now, op.User)
		op.Outcome, op.Error = "noReply", err.Error()
		s.mu.Lock()
		s.profileBackoffUntil = now.Add(profileNoReplyRetry)
		s.lastProfileOp = &op
		s.mu.Unlock()
		_ = s.store.Set(settingProfileBackoff, strconv.FormatInt(now.Add(profileNoReplyRetry).Unix(), 10))
		s.setInstalled(installedProfile{}) // may or may not be on the charger
		s.log.Warn("profile write: no reply, outcome unknown", "op", op.Kind, "err", err)
		s.events.Warn(events.ActionApplyProfile, map[string]any{"cpID": cpID, "op": op.Kind, "periods": op.Periods},
			map[string]any{"error": err.Error(), "noReply": true, "retryInSec": int(profileNoReplyRetry.Seconds())})
		return
	case err != nil:
		s.recordProfileWrite(now, op.User)
		writes := len(s.recentProfileWrites(now))
		s.mu.Lock()
		s.profileFailures++
		failures := s.profileFailures
		wait := refusedBackoff(failures)
		s.profileBackoffUntil = now.Add(wait)
		until := s.profileBackoffUntil
		op.Outcome, op.Error = "refused", err.Error()
		s.lastProfileOp = &op
		s.mu.Unlock()
		_ = s.store.Set(settingProfileBackoff, strconv.FormatInt(until.Unix(), 10))
		_ = s.store.Set(settingProfileFailures, strconv.Itoa(failures))
		s.log.Warn("profile write refused", "op", op.Kind, "periods", op.Periods, "err", err,
			"failures", failures, "backoffUntil", until, "writesInWindow", writes)
		s.events.Warn(events.ActionApplyProfile,
			map[string]any{"cpID": cpID, "op": op.Kind, "periods": op.Periods, "writesInWindow": writes, "user": op.User},
			map[string]any{"error": err.Error(), "refused": true, "failures": failures,
				"backoffSeconds": int(wait.Seconds())})
		return
	}
	s.recordProfileWrite(now, op.User)
	op.Outcome = "accepted"
	s.mu.Lock()
	s.profileFailures = 0
	s.profileBackoffUntil = time.Time{}
	s.profileDeferredLogged = time.Time{}
	s.lastProfileOp = &op
	s.mu.Unlock()
	_ = s.store.Set(settingProfileBackoff, "")
	_ = s.store.Set(settingProfileFailures, "0")
	rec.WrittenAt = now
	s.setInstalled(rec)
}

// markUserAction gives writes in the next userPriority the user's share of
// the budget (no spacing, no backoff).
func (s *Scheduler) markUserAction() {
	s.mu.Lock()
	s.userPriorityUntil = timeNow().Add(userPriority + notifyDebounce)
	s.mu.Unlock()
}

func (s *Scheduler) userActive(now time.Time) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return now.Before(s.userPriorityUntil)
}

// applyProfile keeps the charger's profile in line with what mode and plan
// want now. Cheap and idempotent: it writes only when the installed profile
// would make the charger act differently within profileWriteLead, and never
// beyond the write budget. Called after every recompute and from the 30 s
// control tick.
func (s *Scheduler) applyProfile(mode string, sched *Schedule) {
	cpID := s.store.GetDefault("zappi.charge_box_id", "")
	if cpID == "" {
		return
	}
	s.profileMu.Lock()
	defer s.profileMu.Unlock()

	if s.profileInFlight.Load() { // single flight: the answer decides what's next
		return
	}
	if _, _, connected := s.charger.ConnectorStatus(cpID, 1); !connected {
		return
	}
	// No car: nothing to steer. The profile stays as it is; plugging in
	// re-runs this check.
	if !s.carPlugged() {
		return
	}
	now := timeNow()
	d := deriveDesired(mode, sched, s.store.GetFloat("charger.max_power", 11000), now)
	want := wantedProfile(d, now)

	ip := s.installed()
	// Unknown profile, but the charger is visibly delivering and charging is
	// wanted: it behaves like "no profile". Only the next pause needs a write.
	if ip.State == "" && d.Allow && s.delivering(cpID, now) {
		ip = installedProfile{State: "none"}
	}
	at, diverges := divergence(ip, want, now)
	if !diverges {
		return
	}
	if lead := at.Sub(now); lead > profileWriteLead {
		s.noteProfileDeferred(cpID, "not_needed_yet", at, ip, time.Time{})
		return
	}
	urgent := at.Sub(now) <= urgentWithin
	user := mode != "schedule" || (urgent && s.userActive(now))
	if ok, why, next := s.profileWriteAllowed(now, urgent, user); !ok {
		s.noteProfileDeferred(cpID, why, at, ip, next)
		return
	}

	profile, err := buildProfile(want)
	if err != nil { // never send a shape the cloud refuses
		s.log.Error("refusing to build profile", "err", err, "want", want)
		return
	}
	kind := "hold"
	if len(want.Blocks) > 0 {
		kind = "window"
	}
	op := profileOp{Kind: kind, Source: d.Source, User: user, At: now,
		Periods: len(profile.ChargingSchedule.ChargingSchedulePeriod), ValidTo: want.To}
	s.profileInFlight.Store(true)
	s.mu.Lock()
	sending := op
	sending.Outcome = "sending"
	s.lastProfileOp = &sending
	s.mu.Unlock()
	s.runOp(func() error { return s.charger.SetChargingProfile(cpID, 1, profile) }, func(err error) {
		s.profileWriteDone(cpID, op, err, now, want)
		s.profileInFlight.Store(false)
		if err != nil {
			return
		}
		s.log.Info("charging profile applied", "kind", kind, "source", d.Source, "user", user,
			"periods", op.Periods, "validTo", want.To, "divergedAt", at, "was", ip.State,
			"tookMs", timeNow().Sub(now).Milliseconds())
		s.events.Info(events.ActionApplyProfile,
			map[string]any{"cpID": cpID, "kind": kind, "source": d.Source, "user": user,
				"periods":        op.Periods,
				"writesInWindow": len(s.recentProfileWrites(now)),
				"divergedInMin":  int(at.Sub(now).Minutes()), "was": ip.State},
			map[string]any{"applied": true, "validTo": want.To, "allowEnd": d.AllowEnd, "nextStart": d.NextStart},
		)
	})
}

// carPlugged reports whether the connector shows a connected car.
func (s *Scheduler) carPlugged() bool {
	cpID := s.store.GetDefault("zappi.charge_box_id", "")
	if cpID == "" {
		return false
	}
	status, _, connected := s.charger.ConnectorStatus(cpID, 1)
	return connected && (isPluggedIn(status) || status == "Finishing")
}

// profilePausesNow reports whether the installed profile holds the charger at
// 0 W right now, i.e. an open transaction outside the plan is paused.
func (s *Scheduler) profilePausesNow() bool {
	return s.installed().limitAt(timeNow()) == 0
}

// noteProfileDeferred records (once per divergence moment and reason) that a
// write is being held back, so the log explains why the charger may differ.
func (s *Scheduler) noteProfileDeferred(cpID, why string, at time.Time, ip installedProfile, next time.Time) {
	key := at
	if ip.State == "" {
		key = time.Time{} // unknown profile diverges "now" on every tick
	}
	s.mu.Lock()
	already := s.profileDeferredLogged.Equal(key) && s.profileDeferredWhy == why
	s.profileDeferredLogged = key
	s.profileDeferredWhy = why
	s.profileNextAllowed = next
	s.mu.Unlock()
	if already {
		return
	}
	now := timeNow()
	s.log.Info("profile write deferred", "reason", why, "divergesAt", at, "nextAllowed", next)
	res := map[string]any{"deferred": why, "divergesInMin": int(at.Sub(now).Minutes()),
		"writesInWindow": len(s.recentProfileWrites(now))}
	if !next.IsZero() {
		res["nextAllowed"] = next
	}
	s.events.Info(events.ActionApplyProfile, map[string]any{"cpID": cpID, "installed": ip.State}, res)
}

// NoteExternalProfileWrite records a profile write made outside the
// scheduler (OCPP debug console): it counts against the Zappi write budget
// and what the charger holds becomes unknown.
func (s *Scheduler) NoteExternalProfileWrite() {
	s.recordProfileWrite(timeNow(), true)
	s.setInstalled(installedProfile{})
}

// ResetProfileState marks the charger's profile as unknown, so the next
// applyProfile checks it again. Called on BootNotification.
func (s *Scheduler) ResetProfileState() {
	s.setInstalled(installedProfile{})
}

// ProfileStatus summarizes what grosz wants from the charger, what it
// believes the charger holds and how the last write went.
type ProfileStatus struct {
	InSync         bool       `json:"inSync"`
	WritesLastHour int        `json:"writesLastHour"`
	WriteBudget    int        `json:"writeBudget"`
	BackoffUntil   *time.Time `json:"backoffUntil,omitempty"`
	Paused         bool       `json:"paused"` // transaction held open in a planned gap

	Desired       desired          `json:"desired"`
	Installed     installedProfile `json:"installed"`
	DivergesAt    *time.Time       `json:"divergesAt,omitempty"`
	NextAllowedAt *time.Time       `json:"nextAllowedAt,omitempty"`
	DeferredWhy   string           `json:"deferredWhy,omitempty"`
	LastOp        *profileOp       `json:"lastOp,omitempty"`
	NoCar         bool             `json:"noCar,omitempty"`         // nothing to apply until a car is plugged in
	WaitingForCar string           `json:"waitingForCar,omitempty"` // start held: unplugged | unconfirmed | no_data
	OfferedA      *float64         `json:"offeredA,omitempty"`      // fresh Current.Offered
	PowerW        *float64         `json:"powerW,omitempty"`        // fresh Power.Active.Import
	Attention     string           `json:"attention,omitempty"`
}

// ProfileStatus reports profile sync / budget state for the API.
func (s *Scheduler) ProfileStatus() ProfileStatus {
	now := timeNow()
	mode := s.store.GetDefault("charger.mode", "schedule")
	s.mu.RLock()
	cur := s.current
	backoff := s.profileBackoffUntil
	paused := s.pausedTxnID != 0
	next := s.profileNextAllowed
	why := s.profileDeferredWhy
	var last *profileOp
	if s.lastProfileOp != nil {
		c := *s.lastProfileOp
		last = &c
	}
	attention := s.attention
	plugWait := s.plugWait
	s.mu.RUnlock()

	d := deriveDesired(mode, cur, s.store.GetFloat("charger.max_power", 11000), now)
	ip := s.installed()
	at, diverges := divergence(ip, wantedProfile(d, now), now)
	st := ProfileStatus{
		InSync:         !diverges || at.Sub(now) > profileWriteLead,
		WritesLastHour: len(s.recentProfileWrites(now)),
		WriteBudget:    profileWriteBudget,
		Paused:         paused,
		Desired:        d,
		Installed:      ip,
		LastOp:         last,
		Attention:      attention,
		WaitingForCar:  plugWait,
	}
	if diverges {
		st.DivergesAt = &at
		if why != "" {
			st.DeferredWhy = why
		}
	}
	if !s.carPlugged() {
		// Nothing is written without a car; the profile is checked again
		// at plug-in, so there is nothing pending.
		st.NoCar, st.InSync, st.DivergesAt, st.DeferredWhy = true, true, nil, ""
	}
	if now.Before(backoff) {
		st.BackoffUntil = &backoff
	}
	if diverges && !st.NoCar && next.After(now) {
		st.NextAllowedAt = &next
	}
	if cpID := s.store.GetDefault("zappi.charge_box_id", ""); cpID != "" {
		tel := s.charger.Telemetry(cpID, 1)
		if tel.offeredFresh(now) {
			v := tel.OfferedA
			st.OfferedA = &v
		}
		if tel.powerFresh(now) {
			v := tel.PowerW
			st.PowerW = &v
		}
	}
	return st
}

func (p installedProfile) String() string {
	return fmt.Sprintf("%s %s..%s blocks=%d", p.State, p.From.Format(time.RFC3339), p.To.Format(time.RFC3339), len(p.Blocks))
}

// profileInSync reports whether the installed profile agrees with what
// schedule mode wants for at least the write lead time.
func (s *Scheduler) profileInSync(sched *Schedule) bool {
	now := timeNow()
	want := wantedProfile(deriveDesired("schedule", sched, s.store.GetFloat("charger.max_power", 11000), now), now)
	at, diverges := divergence(s.installed(), want, now)
	return !diverges || at.Sub(now) > profileWriteLead
}
