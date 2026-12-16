package scheduler

import (
	"math/rand"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Regression tests for the incidents found on 2026-12-16, run against a fake
// Zappi that behaves like the live one (fakezappi_test.go).

func zappiScheduler(t *testing.T, z *fakeZappi, mode string) *Scheduler {
	t.Helper()
	s, st := newTestScheduler(t, z)
	_ = st.Set("charger.mode", mode)
	_ = st.Set("charger.max_power", "10800")
	return s
}

func window(start, end time.Time) *Schedule {
	return &Schedule{Slots: []ScheduleSlot{{Date: start.Format("2006-01-02"),
		Periods: []SchedulePeriod{{Start: start, End: end, Power: 10800, Price: 0.5}}}}}
}

// 2026-12-16 13:13: a 48 h hold left from the previous session, the user
// presses Force. v0.5.0 sent ClearChargingProfile (accepted, changes nothing)
// and RemoteStart: the session stayed "Waiting for schedule" until re-plug.
func TestIncident20261216_ForceReleasesLeftoverHold(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 13, 39, 0, time.UTC)
	withNow(t, now)
	z := newFakeZappi()
	z.installHold(now.Add(-8*time.Hour), now.Add(40*time.Hour))
	z.plugIn()
	s := zappiScheduler(t, z, "force")

	s.OnModeChanged("schedule", "force")

	_, refused, clears, starts, stops := z.counts()
	assert.Equal(t, 0, refused)
	assert.Equal(t, 0, clears, "Clear does not release a held session: never used")
	assert.Equal(t, 1, starts)
	assert.Equal(t, 0, stops)
	assert.True(t, z.charging(), "Force must charge without a re-plug")
}

// 2026-12-12: "Charge now" pressed mid-hour while a hold was installed. The
// window started at the current minute, the profile was anchored at the top
// of the hour, so it became [0, P, 0] and was refused until the hour rolled.
func TestIncident20261212_ChargeNowMidHour(t *testing.T) {
	now := time.Date(2026, 12, 12, 8, 58, 51, 0, time.UTC)
	withNow(t, now)
	z := newFakeZappi()
	z.installHold(now.Add(-time.Hour), now.Add(47*time.Hour))
	z.plugIn()
	s := zappiScheduler(t, z, "schedule")
	s.current = window(now, now.Add(time.Hour))
	s.markUserAction()

	s.controlCharging() // write [P, 0] + RemoteStart
	s.controlCharging()

	_, refused, _, _, _ := z.counts()
	assert.Equal(t, 0, refused)
	assert.True(t, z.charging())
}

// 2026-12-02: plugged at 16:01 with a leftover hold; the plan had two
// windows that night. Every replacement profile had the refused shape and
// each refusal backed off 60 min: the first 5.5 h window was missed.
func TestIncident20261202_LeftoverHoldDoesNotMissWindows(t *testing.T) {
	t0 := time.Date(2026, 12, 2, 15, 0, 0, 0, time.UTC)
	withNow(t, t0)
	z := newFakeZappi()
	z.installHold(t0.Add(-10*time.Hour), t0.Add(38*time.Hour))
	z.plugIn()
	s := zappiScheduler(t, z, "schedule")
	w1s, w1e := t0.Add(7*time.Hour), t0.Add(9*time.Hour)   // 22:00-00:00
	w2s, w2e := t0.Add(12*time.Hour), t0.Add(14*time.Hour) // 03:00-05:00
	s.current = &Schedule{Slots: []ScheduleSlot{{Date: "2026-12-03", Periods: []SchedulePeriod{
		{Start: w1s, End: w1e, Power: 10800}, {Start: w2s, End: w2e, Power: 10800}}}}}

	in, inCharging, out, outCharging := 0, 0, 0, 0
	for at := t0; at.Before(t0.Add(16 * time.Hour)); at = at.Add(30 * time.Second) {
		withNow(t, at)
		s.controlCharging()
		inWindow := (!at.Before(w1s) && at.Before(w1e)) || (!at.Before(w2s) && at.Before(w2e))
		if inWindow {
			in++
			if z.charging() {
				inCharging++
			}
		} else if z.txnID != 0 {
			out++
			if z.charging() {
				outCharging++
			}
		}
	}
	sets, refused, clears, _, stops := z.counts()
	assert.Equal(t, 0, refused)
	assert.Equal(t, 0, clears)
	assert.Equal(t, 0, stops, "never RemoteStop for plan reasons")
	assert.GreaterOrEqual(t, float64(inCharging)/float64(in), 0.95, "charging during planned windows")
	assert.LessOrEqual(t, outCharging, 4, "paused between and after windows (within one tick)")
	assert.LessOrEqual(t, sets, 6, "about one write per window plus holds")
	t.Logf("writes=%d in-window charging %d/%d, out-of-window charging %d/%d", sets, inCharging, in, outCharging, out)
}

// 2026-12-12 10:59-14:26: target reached, the session paused by the hold;
// v0.5.0 sent RemoteStop every 5 min (41 times), the Zappi ignored them.
func TestIncident20261212_NoStopAtTarget(t *testing.T) {
	now := time.Date(2026, 12, 12, 9, 59, 0, 0, time.UTC)
	withNow(t, now)
	z := newFakeZappi()
	z.plugIn()
	s := zappiScheduler(t, z, "schedule")
	_ = s.store.Set("scheduler.current_soc", "80")
	s.current = nil // target reached: nothing planned
	z.txnID = 110
	for i := 0; i < 50; i++ {
		withNow(t, now.Add(time.Duration(i)*5*time.Minute))
		s.controlCharging()
	}
	_, refused, _, _, stops := z.counts()
	assert.Equal(t, 0, stops)
	assert.Equal(t, 0, refused)
	assert.False(t, z.charging(), "held by the profile")
	assert.Equal(t, 110, z.txnID, "transaction stays open until unplug")
}

// Off pauses with a hold; RemoteStop only if the car keeps drawing power.
func TestOff_PausesWithHoldNotStop(t *testing.T) {
	now := time.Date(2026, 12, 16, 13, 0, 0, 0, time.UTC)
	withNow(t, now)
	z := newFakeZappi()
	z.plugIn()
	z.txnID = 113
	s := zappiScheduler(t, z, "off")
	s.OnModeChanged("force", "off")
	assert.False(t, z.charging())
	withNow(t, now.Add(5*time.Minute))
	s.controlCharging()
	_, _, _, _, stops := z.counts()
	assert.Equal(t, 0, stops)
	assert.Equal(t, 113, z.txnID)
}

// Edits that only change windows after the next planned start cost no write.
func TestEditsAfterNextStartCostNoWrite(t *testing.T) {
	now := time.Date(2026, 12, 16, 18, 0, 0, 0, time.UTC)
	withNow(t, now)
	z := newFakeZappi()
	z.plugIn()
	s := zappiScheduler(t, z, "schedule")
	next := now.Add(5 * time.Hour)
	plan := func(later time.Time) *Schedule {
		return &Schedule{Slots: []ScheduleSlot{{Date: "x", Periods: []SchedulePeriod{
			{Start: next, End: next.Add(time.Hour), Power: 10800},
			{Start: later, End: later.Add(time.Hour), Power: 10800}}}}}
	}
	s.current = plan(now.Add(9 * time.Hour))
	s.controlCharging()
	sets, _, _, _, _ := z.counts()
	require.Equal(t, 1, sets, "hold until the next start")
	for i := 0; i < 5; i++ {
		withNow(t, now.Add(time.Duration(i+1)*time.Minute))
		s.current = plan(now.Add(time.Duration(8+i) * time.Hour))
		s.controlCharging()
	}
	sets, _, _, _, _ = z.counts()
	assert.Equal(t, 1, sets)
}

// Shape invariant: whatever the plan, nothing the charger refuses is sent.
func TestShapeInvariant_RandomPlans(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	base := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 300; i++ {
		now := base.Add(time.Duration(rng.Intn(24*60)) * time.Minute)
		var periods []SchedulePeriod
		for h := 0; h < 30; h++ {
			if rng.Intn(4) == 0 {
				st := base.Add(time.Duration(h) * time.Hour)
				periods = append(periods, SchedulePeriod{Start: st, End: st.Add(time.Hour), Power: 10800})
			}
		}
		sched := &Schedule{Slots: []ScheduleSlot{{Date: "x", Periods: periods}}}
		for _, mode := range []string{"schedule", "force", "off"} {
			p, err := buildProfile(wantedProfile(deriveDesired(mode, sched, 10800, now), now))
			require.NoError(t, err)
			per := p.ChargingSchedule.ChargingSchedulePeriod
			require.LessOrEqual(t, len(per), 2)
			require.Equal(t, 0, per[0].StartPeriod)
			if len(per) == 2 {
				require.Greater(t, per[0].Limit, 0.0)
				require.Equal(t, 0.0, per[1].Limit)
			}
		}
	}
}
