package scheduler

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/lorenzodonini/ocpp-go/ocpp1.6/types"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/consi/grosz/internal/tariff"
)

// failingCharger wraps mockCharger and can fail SetChargingProfile on demand.
type failingCharger struct {
	mockCharger
	failSet bool
	setErr  error // default: a refusal as Zappi sends it
}

func (f *failingCharger) SetChargingProfile(cpID string, connectorID int, profile *types.ChargingProfile) error {
	if f.failSet {
		f.mu.Lock()
		f.profileAttempts++
		f.mu.Unlock()
		if f.setErr != nil {
			return f.setErr
		}
		return errors.New("ocpp message (1): InternalError - Not enough slots")
	}
	return f.mockCharger.SetChargingProfile(cpID, connectorID, profile)
}

// plannedAt is a plan with one block [start, end).
func plannedAt(start, end time.Time) *Schedule {
	return &Schedule{Slots: []ScheduleSlot{{
		Date:    start.Format("2006-01-02"),
		Periods: []SchedulePeriod{{Start: start, End: end, Power: 11000, Price: 0.30}},
	}}}
}

func pluggedScheduler(t *testing.T) (*Scheduler, *mockCharger) {
	t.Helper()
	mock := &mockCharger{connected: true, status: "Preparing"}
	s, _ := newTestScheduler(t, mock)
	return s, mock
}

func profileCount(m *mockCharger) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.profiles
}

// --- wanted profile / divergence ---

func TestWantedProfile_Shapes(t *testing.T) {
	now := time.Date(2026, 12, 16, 13, 13, 0, 0, time.UTC)
	anchor := now.Truncate(time.Hour)

	// Window in progress, another later: [P, 0 at end], valid to next start.
	sched := &Schedule{Slots: []ScheduleSlot{{Date: "x", Periods: []SchedulePeriod{
		{Start: now, End: now.Add(time.Hour), Power: 11000},
		{Start: now.Add(5 * time.Hour), End: now.Add(6 * time.Hour), Power: 11000}}}}}
	w := wantedProfile(deriveDesired("schedule", sched, 11000, now), now)
	require.Len(t, w.Blocks, 1)
	assert.Equal(t, anchor, w.Blocks[0].Start, "P at startPeriod 0, even mid-hour")
	assert.Equal(t, now.Add(time.Hour), w.Blocks[0].End)
	assert.Equal(t, now.Add(5*time.Hour), w.To)

	// Idle: [0] until the next start.
	w = wantedProfile(deriveDesired("schedule", plannedAt(now.Add(3*time.Hour), now.Add(4*time.Hour)), 11000, now), now)
	assert.Empty(t, w.Blocks)
	assert.Equal(t, now.Add(3*time.Hour), w.To)

	// Nothing planned / off: [0] for 48 h.
	w = wantedProfile(deriveDesired("off", nil, 11000, now), now)
	assert.Equal(t, now.Add(profileHoldValidity), w.To)

	// A start within 2 minutes counts as now (no 1-minute hold).
	w = wantedProfile(deriveDesired("schedule", plannedAt(now.Add(time.Minute), now.Add(time.Hour)), 11000, now), now)
	assert.Len(t, w.Blocks, 1)
}

func TestDivergence(t *testing.T) {
	now := time.Date(2026, 11, 16, 21, 10, 0, 0, time.UTC)
	hold := wantedProfile(deriveDesired("schedule", plannedAt(now.Add(2*time.Hour), now.Add(3*time.Hour)), 11000, now), now)

	at, ok := divergence(installedProfile{}, hold, now)
	assert.True(t, ok, "unknown profile always diverges")
	assert.Equal(t, now, at)

	_, ok = divergence(hold, hold, now)
	assert.False(t, ok)

	// Later: the same hold still agrees with the wanted one (no rewrite storm).
	later := now.Add(time.Hour)
	_, ok = divergence(hold, wantedProfile(deriveDesired("schedule", plannedAt(now.Add(2*time.Hour), now.Add(3*time.Hour)), 11000, later), later), later)
	assert.False(t, ok)

	// Window start: the expired hold equals "charge"; it only differs at the window end.
	ws := now.Add(2 * time.Hour)
	win := wantedProfile(deriveDesired("schedule", plannedAt(ws, ws.Add(time.Hour)), 11000, ws), ws)
	at, ok = divergence(hold, win, ws)
	assert.True(t, ok)
	assert.Equal(t, ws.Add(time.Hour), at)

	// "No profile" and a positive limit are the same to the car.
	at, _ = divergence(installedProfile{State: "none"}, wantedProfile(deriveDesired("force", nil, 11000, now), now), now)
	assert.Greater(t, at.Sub(now), profileWriteLead, "force with no profile: nothing to write")
	at, ok = divergence(installedProfile{State: "none"}, hold, now)
	assert.True(t, ok)
	assert.Equal(t, now, at)
}

// --- applyProfile ---

func TestApplyProfile_WritesWhenUnknown(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 1, profileCount(mock))
	assert.Equal(t, "plan", s.installed().State)

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 1, profileCount(mock), "no rewrite when the charger already agrees")
	assert.Equal(t, 0, mock.clears)
}

func TestApplyProfile_UnknownButDeliveringNeedsNoWrite(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	mock := &mockCharger{connected: true, status: "Charging", txnID: 113,
		tel: Telemetry{OfferedA: 16, OfferedAt: now, PowerW: 10800, PowerAt: now}}
	s, _ := newTestScheduler(t, mock)
	s.applyProfile("force", nil)
	assert.Equal(t, 0, profileCount(mock), "charging as wanted: leave it")
}

func TestApplyProfile_NoWriteWithoutCar(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	mock := &mockCharger{connected: true, status: "Available"}
	s, _ := newTestScheduler(t, mock)

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 0, profileCount(mock), "nothing to steer without a car")
	assert.Equal(t, 0, mock.clears, "no clear on unplug either")
}

func TestApplyProfile_NoWhenDisconnectedOrNoCpID(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	mock := &mockCharger{connected: false, status: "Preparing"}
	s, st := newTestScheduler(t, mock)
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	mock.connected = true
	_ = st.Delete("zappi.charge_box_id")
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 0, profileCount(mock))
}

// Changes after the next planned start never need a write; moving the next
// start is written profileWriteLead before it matters.
func TestApplyProfile_FutureChangeDeferredAndCoalesced(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)
	s.applyProfile("schedule", plannedAt(now.Add(3*time.Hour), now.Add(4*time.Hour)))
	require.Equal(t, 1, profileCount(mock))

	for i := 0; i < 5; i++ { // the plan keeps moving, all beyond the lead
		withNow(t, now.Add(time.Duration(i*10)*time.Minute))
		s.applyProfile("schedule", plannedAt(now.Add(time.Duration(5+i)*time.Hour), now.Add(time.Duration(6+i)*time.Hour)))
	}
	assert.Equal(t, 1, profileCount(mock), "not needed until the old hold would expire")

	withNow(t, now.Add(3*time.Hour-profileWriteLead))
	s.applyProfile("schedule", plannedAt(now.Add(9*time.Hour), now.Add(10*time.Hour)))
	assert.Equal(t, 2, profileCount(mock), "written once, just before the charger would act wrongly")
}

func TestApplyProfile_ImmediateChangeIsWritten(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)
	s.applyProfile("schedule", plannedAt(now, now.Add(2*time.Hour)))
	withNow(t, now.Add(30*time.Minute))
	s.applyProfile("schedule", plannedAt(now.Add(5*time.Hour), now.Add(6*time.Hour))) // charging now must stop
	assert.Equal(t, 2, profileCount(mock))
}

// The hold is renewed only when it is about to expire.
func TestApplyProfile_HoldWrittenOnceNotDaily(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)
	s.applyProfile("schedule", nil)
	require.Equal(t, 1, profileCount(mock))
	to := s.installed().To

	withNow(t, now.Add(25*time.Hour))
	s.applyProfile("schedule", nil)
	assert.Equal(t, 1, profileCount(mock), "next day: still held")

	withNow(t, to.Add(-profileWriteLead))
	s.applyProfile("schedule", nil)
	assert.Equal(t, 2, profileCount(mock), "renewed just before it expires")
}

func TestApplyProfile_BudgetSpacingAndRestart(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)

	// Automatic writes: spaced, at most profileAutoBudget per hour.
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	withNow(t, now.Add(time.Minute))
	s.applyProfile("schedule", nil) // pause now
	assert.Equal(t, 1, profileCount(mock), "urgent auto write: 2 min spacing")
	withNow(t, now.Add(3*time.Minute))
	s.applyProfile("schedule", nil)
	assert.Equal(t, 2, profileCount(mock))
	withNow(t, now.Add(6*time.Minute))
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 3, profileCount(mock))
	withNow(t, now.Add(9*time.Minute))
	s.applyProfile("schedule", nil)
	assert.Equal(t, 3, profileCount(mock), "auto share of the budget used up")

	// A user action still gets through (its own share).
	s.markUserAction()
	s.applyProfile("schedule", nil)
	assert.Equal(t, 4, profileCount(mock), "user writes are not starved by automatic ones")

	// Restart on the same store: budget and installed profile survive.
	s2 := &Scheduler{charger: mock, store: s.store, events: s.events, log: s.log}
	s2.loadProfileState()
	assert.Equal(t, "plan", s2.installed().State)
	assert.Len(t, s2.recentProfileWrites(timeNow()), 4)
}

// A refusal backs off 1, 2, 5, 10 minutes, persisted, counted in the budget.
func TestApplyProfile_RefusalBacksOffAndPersists(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	fc := &failingCharger{mockCharger: mockCharger{connected: true, status: "Preparing"}, failSet: true}
	s, st := newTestScheduler(t, &fc.mockCharger)
	s.charger = fc

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 1, fc.profileAttempts)
	assert.Equal(t, "", s.installed().State, "still unknown after a refusal")
	assert.Len(t, s.recentProfileWrites(now), 1, "refused attempts count")

	fc.failSet = false
	s2 := &Scheduler{charger: fc, store: st, events: s.events, log: s.log}
	_ = st.Set(settingProfileSchema, profileSchema)
	s2.loadProfileState()
	withNow(t, now.Add(30*time.Second))
	s2.applyProfile("schedule", plannedAt(now, now.Add(2*time.Hour)))
	assert.Equal(t, 0, fc.profiles, "backoff survives restart")

	withNow(t, now.Add(2*time.Minute+time.Second))
	s2.applyProfile("schedule", plannedAt(now, now.Add(2*time.Hour)))
	assert.Equal(t, 1, fc.profiles)
	assert.Equal(t, "0", st.GetDefault(settingProfileFailures, ""))
}

func TestApplyProfile_NoReplyIsNotARefusal(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	fc := &failingCharger{mockCharger: mockCharger{connected: true, status: "Preparing"}, failSet: true,
		setErr: errors.New("timeout waiting for SetChargingProfile")}
	s, st := newTestScheduler(t, &fc.mockCharger)
	s.charger = fc

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, "0", st.GetDefault(settingProfileFailures, "0"), "no failure step")
	assert.Equal(t, "noReply", s.lastProfileOp.Outcome)
	fc.failSet = false
	withNow(t, now.Add(profileNoReplyRetry+time.Second))
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 1, fc.profiles, "retried after 2 min")
}

func TestApplyProfile_UndeliveredNotCounted(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	fc := &failingCharger{mockCharger: mockCharger{connected: true, status: "Preparing"}, failSet: true,
		setErr: errors.New("send SetChargingProfile: cannot send request 1, no client CP001 exists")}
	s, _ := newTestScheduler(t, &fc.mockCharger)
	s.charger = fc

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Empty(t, s.recentProfileWrites(now), "never reached the charger")
	fc.failSet = false
	withNow(t, now.Add(profileTransportBackoff+time.Second))
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 1, fc.profiles)
}

func TestApplyProfile_ResetProfileStateForcesWrite(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	s.ResetProfileState()
	withNow(t, now.Add(profileUrgentSpacing+time.Minute))
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	assert.Equal(t, 2, profileCount(mock))
}

// Records from v0.5.0: "none" (from a Clear) and multi-block shapes become
// unknown; the old backoff is dropped.
func TestLoadProfileState_Migration(t *testing.T) {
	s, _ := pluggedScheduler(t)
	st := s.store
	_ = st.Set(settingProfileInstalled, `{"state":"none"}`)
	_ = st.Set(settingProfileBackoff, "9999999999")
	_ = st.Set(settingProfileFailures, "7")
	s.loadProfileState()
	assert.Equal(t, "", s.installed().State)
	assert.True(t, s.profileBackoffUntil.IsZero())
	assert.Equal(t, 0, s.profileFailures)

	// A second start keeps a valid record.
	s.setInstalled(installedProfile{State: "plan", From: time.Unix(0, 0).UTC(), To: time.Unix(3600, 0).UTC()})
	s.loadProfileState()
	assert.Equal(t, "plan", s.installed().State)
}

// --- force mode / ClearSchedule ---

func TestForce_WritesWindowOnlyWhenHoldInTheWay(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)
	_ = s.store.Set("charger.mode", "force")

	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour))) // charging allowed now
	s.controlCharging()
	assert.Equal(t, 1, profileCount(mock), "profile allows power: nothing to write")

	withNow(t, now.Add(2*time.Hour)) // [P, 0] ended: 0 W now
	s.controlCharging()
	assert.Equal(t, 2, profileCount(mock), "released with a window profile")
	assert.True(t, s.installed().allowsAt(timeNow()))
	assert.Equal(t, 0, mock.clears, "never Clear")
	s.controlCharging()
	assert.Equal(t, 2, profileCount(mock))
}

func TestClearSchedule_DoesNotWrite(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	s, mock := pluggedScheduler(t)
	s.applyProfile("schedule", plannedAt(now, now.Add(time.Hour)))
	s.ClearSchedule()
	assert.Equal(t, 0, mock.clears)
	assert.Equal(t, 1, profileCount(mock))
}

// --- Finishing recovery ---

func TestFinishing_RejectedStartReconnectsThenStarts(t *testing.T) {
	now := time.Now()
	withNow(t, now)
	mock := &mockCharger{connected: true, status: "Finishing", startErr: errors.New("RemoteStartTransaction: Rejected")}
	s, st := newTestScheduler(t, mock)
	_ = st.Set("charger.mode", "schedule")
	s.setInstalled(installedProfile{State: "none"}) // keep profile writes out of the way
	s.current = plannedAt(now.Add(-time.Minute), now.Add(time.Hour))

	s.controlCharging()
	assert.Equal(t, 1, mock.starts)
	assert.Equal(t, 1, mock.reconnects, "rejected in Finishing: drop the connection")

	s.controlCharging()
	assert.Equal(t, 1, mock.starts, "wait for the charger to settle after reconnect")

	s.lastFinishingReconnect = time.Now().Add(-finishingReconnectSettle - time.Second)
	mock.startErr = nil
	s.controlCharging()
	assert.Equal(t, 2, mock.starts, "start right after the reconnect")

	// Still rejected later: no second reconnect within the hour.
	mock.startErr = errors.New("RemoteStartTransaction: Rejected")
	s.lastFinishingStart = time.Time{}
	s.controlCharging()
	assert.Equal(t, 3, mock.starts)
	assert.Equal(t, 1, mock.reconnects)
}

func TestFinishing_NoRecoveryOutsidePlan(t *testing.T) {
	now := time.Now()
	withNow(t, now)
	mock := &mockCharger{connected: true, status: "Finishing"}
	s, st := newTestScheduler(t, mock)
	_ = st.Set("charger.mode", "schedule")
	s.setInstalled(installedProfile{State: "none"})
	s.current = plannedAt(now.Add(2*time.Hour), now.Add(3*time.Hour))

	s.controlCharging()
	assert.Equal(t, 0, mock.starts)
	assert.Equal(t, 0, mock.reconnects)
}

// --- Recompute integration ---

func TestRecompute_IdenticalSchedule_NoOcppTraffic(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	mock := &mockCharger{connected: true, status: "Preparing"}
	s, st := newTestScheduler(t, mock)
	_ = st.Set("charger.mode", "schedule")
	_ = st.Set("charger.max_power", "11000")
	_ = st.Set("scheduler.current_soc", "65")
	_ = st.Set("scheduler.safe_soc", "70") // ~1h needed, must charge
	_ = st.Set("scheduler.departure_time", now.Add(24*time.Hour).Format("15:04"))
	s.tariff = &mockTariff{rates: []tariff.Rate{
		{Start: now, End: now.Add(time.Hour), Price: 0.30},
		{Start: now.Add(time.Hour), End: now.Add(2 * time.Hour), Price: 0.50},
	}}

	s.recompute()
	assert.Equal(t, 1, profileCount(mock), "first recompute should send profile")
	s.recompute()
	assert.Equal(t, 1, profileCount(mock), "identical recompute should not send another profile")
	assert.Equal(t, 0, mock.clears, "should never clear")
}

func TestProfileBurst_ConcurrentRecomputesWriteOnce(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	mock := &mockCharger{connected: true, status: "Preparing"}
	s, st := newTestScheduler(t, mock)
	_ = st.Set("charger.mode", "schedule")
	_ = st.Set("charger.max_power", "11000")
	_ = st.Set("scheduler.current_soc", "65")
	_ = st.Set("scheduler.safe_soc", "70")
	_ = st.Set("scheduler.departure_time", now.Add(24*time.Hour).Format("15:04"))
	s.tariff = &mockTariff{rates: []tariff.Rate{
		{Start: now, End: now.Add(time.Hour), Price: 0.30},
		{Start: now.Add(time.Hour), End: now.Add(2 * time.Hour), Price: 0.50},
	}}

	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.recompute()
		}()
	}
	wg.Wait()
	assert.Equal(t, 1, profileCount(mock), "burst of recomputes should only send 1 profile")
	assert.Equal(t, 0, mock.clears)
}

// Without a car nothing is pending, whatever the profile record says.
func TestProfileStatus_NoCarIsNotPending(t *testing.T) {
	mock := &mockCharger{connected: true, status: "Available"}
	s, st := newTestScheduler(t, mock)
	_ = st.Set("charger.mode", "force")
	ps := s.ProfileStatus()
	assert.True(t, ps.NoCar)
	assert.True(t, ps.InSync)
	assert.Nil(t, ps.NextAllowedAt)
}
