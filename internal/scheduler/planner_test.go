package scheduler

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/consi/grosz/internal/store"
	"github.com/consi/grosz/internal/tariff"
)

var waw, _ = time.LoadLocation("Europe/Warsaw")

// hourly rates from `from` with the given prices.
func hourly(from time.Time, prices ...float64) []tariff.Rate {
	out := make([]tariff.Rate, len(prices))
	for i, p := range prices {
		s := from.Add(time.Duration(i) * time.Hour)
		out[i] = tariff.Rate{Start: s, End: s.Add(time.Hour), Price: p}
	}
	return out
}

func baseInput(now time.Time, rates []tariff.Rate, soc float64) PlanInput {
	return PlanInput{
		Now: now, Loc: waw, Rates: rates, SoC: soc, BatteryKWh: 52, Efficiency: 0.9, PowerW: 10800,
		NormalTarget: 80, CarLimit: 80, Floor: 15, Safe: 50, DepartureH: 7,
		PluggedNow: true, DailyKWh: 6,
	}
}

func starts(s *Schedule) []int {
	var out []int
	for _, p := range s.ActivePeriods() {
		out = append(out, p.Start.In(waw).Hour())
	}
	return out
}

// 18:00, prices until tomorrow 24:00 known (midday tomorrow cheapest).
func eveningRates() (time.Time, []tariff.Rate) {
	now := time.Date(2026, 11, 16, 18, 0, 0, 0, waw)
	night := []float64{1.6, 1.5, 0.99, 1.02, 0.97, 1.11, 1.13, 1.12, 1.14, 1.16, 1.10, 1.35, 1.3}            // 18..06
	day := []float64{1.2, 1.1, 1.0, 0.40, 0.35, 0.38, 0.6, 0.9, 1.3, 1.6, 1.7, 1.6, 1.5, 1.4, 1.2, 1.1, 1.0} // 07..23
	return now, hourly(now, append(night, day...)...)
}

func TestPlan_BelowSafeChargesBeforeDeparture(t *testing.T) {
	now, rates := eveningRates()
	s, mode := Plan(baseInput(now, rates, 45))
	require.NotNil(t, s)
	assert.Equal(t, ModeCharge, mode)
	for _, p := range s.ActivePeriods() {
		assert.True(t, p.Start.Before(time.Date(2026, 11, 17, 7, 0, 0, 0, waw)), "must finish before departure")
		assert.Equal(t, ReasonNeeded, p.Reason)
	}
	assert.Equal(t, 80.0, s.Target)
}

func TestPlan_SafeSoCWaitsForCheaperMidday(t *testing.T) {
	now, rates := eveningRates()
	s, mode := Plan(baseInput(now, rates, 65))
	require.NotNil(t, s)
	assert.Equal(t, ModeWait, mode)
	assert.Equal(t, []int{11}, starts(s), "tomorrow's cheap midday hour instead of tonight")
}

func TestPlan_TripTargetMustBeReadyByDeparture(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 75)
	in.CarLimit = 100
	s, mode := Plan(in)
	require.NotNil(t, s)
	assert.Equal(t, ModeTrip, mode)
	assert.Equal(t, 100.0, s.Target)
	for _, p := range s.ActivePeriods() {
		assert.True(t, p.Start.Before(time.Date(2026, 11, 17, 7, 0, 0, 0, waw)))
		assert.Equal(t, ReasonTrip, p.Reason)
	}
}

func TestPlan_RaisedForFillIsNotATrip(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 65)
	in.CarLimit, in.FillRaised = 100, true
	_, mode := Plan(in)
	assert.Equal(t, ModeWait, mode)
}

func TestPlan_BelowFloorChargesImmediately(t *testing.T) {
	now, rates := eveningRates()
	s, mode := Plan(baseInput(now, rates, 10))
	require.NotNil(t, s)
	assert.Equal(t, ModeFloor, mode)
	assert.Equal(t, 18, starts(s)[0], "starts now despite 1.60 PLN")
}

func TestPlan_NegativeAlwaysChargesEvenWhenFull(t *testing.T) {
	now := time.Date(2026, 5, 10, 9, 0, 0, 0, waw)
	in := baseInput(now, hourly(now, 0.2, -0.1, 0.3), 79.5)
	s, mode := Plan(in)
	require.NotNil(t, s)
	assert.Equal(t, ModeFull, mode)
	assert.Equal(t, []int{10}, starts(s))
	assert.Equal(t, ReasonNegative, s.ActivePeriods()[0].Reason)
}

func TestPlan_NegativePrefersTheBestHourWhenRoomIsLimited(t *testing.T) {
	now := time.Date(2026, 5, 10, 11, 0, 0, 0, waw)
	// Room ~1 hour: today's -0.05 vs tomorrow's -0.40 at 12:00.
	prices := make([]float64, 26)
	for i := range prices {
		prices[i] = 0.5
	}
	prices[1] = -0.05 // today 12:00
	prices[25] = -0.40
	in := baseInput(now, hourly(now, prices...), 70)
	in.DailyKWh = 0
	s, _ := Plan(in)
	require.NotNil(t, s)
	var neg []time.Time
	for _, p := range s.ActivePeriods() {
		if p.Reason == ReasonNegative {
			neg = append(neg, p.Start)
		}
	}
	require.Len(t, neg, 1)
	assert.Equal(t, now.Add(25*time.Hour), neg[0], "keep the headroom for tomorrow's better price")
}

func TestPlan_CheapFillAboveTarget(t *testing.T) {
	now := time.Date(2026, 6, 10, 9, 0, 0, 0, waw)
	in := baseInput(now, hourly(now, 0.3, 0.6), 80)
	in.CheapFillPrice, in.CheapFillSoC = 0.45, 100
	s, _ := Plan(in)
	require.NotNil(t, s)
	p := s.ActivePeriods()[0]
	assert.Equal(t, ReasonCheapFill, p.Reason)
	assert.Equal(t, 100.0, p.FillSoC)
	assert.Len(t, s.ActivePeriods(), 1)
}

func TestPlan_UnpluggedUsesPlugPattern(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 65)
	in.PluggedNow = false
	// Usually plugged only at night (20:00-07:00).
	in.PlugPattern = map[[2]int]float64{}
	for wd := 0; wd < 7; wd++ {
		for h := 0; h < 24; h++ {
			v := 0.0
			if h >= 20 || h < 7 {
				v = 0.9
			}
			in.PlugPattern[[2]int{wd, h}] = v
		}
	}
	s, _ := Plan(in)
	require.NotNil(t, s)
	for _, h := range starts(s) {
		assert.True(t, h >= 20 || h < 7, "midday is cheaper but the car is usually away: hour %d", h)
	}
}

// The reported case: 21:00 (0.987) and 23:00 (0.974) were picked with a
// 1.024 gap at 22:00. Bridging costs ~0.4 PLN, so it becomes one block.
func TestPlan_GapFillMakesOneBlock(t *testing.T) {
	now := time.Date(2026, 11, 16, 19, 0, 0, 0, waw)
	in := baseInput(now, hourly(now, 1.54, 1.60, 0.987, 1.024, 0.974, 1.114, 1.127), 61)
	in.Safe = 70
	in.DepartureH = 2
	s, _ := Plan(in)
	require.NotNil(t, s)
	h := starts(s)
	require.Len(t, h, 2)
	assert.Equal(t, 1, h[1]-h[0], "adjacent hours: %v", h)
}

func TestPlan_StickyKeepsPreviousPlanWhenNotMeaningfullyCheaper(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 45)
	first, _ := Plan(in)
	require.NotNil(t, first)
	// A tiny price change elsewhere and an SoC tick must not reshuffle.
	rates2 := append([]tariff.Rate(nil), rates...)
	rates2[5].Price -= 0.02
	in2 := baseInput(now.Add(5*time.Minute), rates2, 46)
	in2.Prev = first
	second, _ := Plan(in2)
	require.NotNil(t, second)
	assert.Equal(t, starts(first), starts(second))
}

func TestPlan_OverridesChangeTheSignature(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 45)
	first, _ := Plan(in)
	in2 := baseInput(now, rates, 45)
	in2.Prev = first
	in2.Blocks = []store.ScheduleOverride{{Kind: store.OverrideKindBlock, Start: first.ActivePeriods()[0].Start, End: first.ActivePeriods()[0].End}}
	second, _ := Plan(in2)
	require.NotNil(t, second)
	assert.NotEqual(t, starts(first)[0], starts(second)[0], "a new block window must re-plan")
}

func TestPlan_MaxPriceOnlyWhenWaiting(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 45)
	in.MaxPrice = 0.5
	s, _ := Plan(in)
	require.NotNil(t, s, "below safe: max price is ignored")
}

func TestPlan_FullWithPositivePricesPlansNothing(t *testing.T) {
	now, rates := eveningRates()
	s, mode := Plan(baseInput(now, rates, 80))
	assert.Nil(t, s)
	assert.Equal(t, ModeFull, mode)
}

// Regression 2026-11-16: an unpriced (placeholder) hour removed from the
// price list must not survive in the plan through stickiness.
func TestPlan_StickyDropsHoursNoLongerPriced(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 45)
	first, _ := Plan(in)
	require.NotNil(t, first)
	gone := first.ActivePeriods()[0].Start
	var rates2 []tariff.Rate
	for _, r := range rates {
		if !r.Start.Equal(gone) {
			rates2 = append(rates2, r)
		}
	}
	in2 := baseInput(now, rates2, 45)
	in2.Prev = first
	second, _ := Plan(in2)
	require.NotNil(t, second)
	for _, p := range second.ActivePeriods() {
		assert.NotEqual(t, gone, p.Start)
	}
}

// Must-charge with the car away and no usual plug-in hours tonight: still
// show the cheapest hours before departure instead of an empty plan.
func TestPlan_MustChargeFallsBackWhenUsualHoursMissing(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 45)
	in.PluggedNow = false
	in.PlugPattern = map[[2]int]float64{{0, 0}: 0} // history exists, never plugged
	s, mode := Plan(in)
	require.NotNil(t, s)
	assert.Equal(t, ModeCharge, mode)
	assert.NotEmpty(t, s.ActivePeriods())
}

// A plugged-in car charging toward the target must not flip to "wait" when
// its SoC crosses Safe mid-session (live 2026-11-16: 59% → 60% re-planned,
// the profile write hit the Zappi quota and the session was stopped).
func TestPlan_ChargeModeLatchedWhilePlugged(t *testing.T) {
	now, rates := eveningRates()
	prev, mode := Plan(baseInput(now, rates, 45))
	require.Equal(t, ModeCharge, mode)

	in := baseInput(now.Add(10*time.Minute), rates, 65)
	in.Prev = prev
	s, mode := Plan(in)
	require.NotNil(t, s)
	assert.Equal(t, ModeCharge, mode, "stay in charge mode while plugged")

	in.PluggedNow = false
	_, mode = Plan(in)
	assert.Equal(t, ModeWait, mode, "unplugged: free to defer again")
}

// 2026-11-22 00:03: charging started at 00:00 as planned; three minutes
// later a smaller need made the cheapest-N choice drop the hour in progress
// (only 13:00 kept). The window in progress is now committed.
func TestPlan_WindowInProgressIsCommitted(t *testing.T) {
	start := time.Date(2026, 11, 22, 0, 0, 0, 0, waw)
	rates := hourly(start, 0.95, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 0.80, 1.2)
	prev := &Schedule{Mode: ModeWait, Slots: []ScheduleSlot{{Date: "2026-11-22", Periods: []SchedulePeriod{
		{Start: start, End: start.Add(time.Hour), Power: 10800, Price: 0.95, Source: sourceAuto, Reason: ReasonCheapest},
		{Start: start.Add(13 * time.Hour), End: start.Add(14 * time.Hour), Power: 10800, Price: 0.80, Source: sourceAuto, Reason: ReasonCheapest},
	}}}}
	in := baseInput(start.Add(3*time.Minute), rates, 66)
	in.Safe, in.DepartureH, in.Prev = 60, 7, prev

	s, _ := Plan(in)
	require.NotNil(t, s)
	assert.Contains(t, starts(s), 0, "the hour being charged stays in the plan")
	assert.True(t, s.Committed)

	// Unplugged: nothing to commit.
	in.PluggedNow = false
	s, _ = Plan(in)
	if s != nil {
		assert.False(t, s.Committed)
	}

	// A block over the hour cuts it.
	in.PluggedNow = true
	in.Blocks = []store.ScheduleOverride{{Kind: store.OverrideKindBlock, Start: start, End: start.Add(time.Hour)}}
	s, _ = Plan(in)
	require.NotNil(t, s)
	assert.NotContains(t, starts(s), 0)
}

// Unknown plug state (charger offline, e.g. right after a deploy) keeps the
// commitment.
func TestPlan_CommitmentSurvivesUnknownPlugState(t *testing.T) {
	start := time.Date(2026, 12, 15, 3, 0, 0, 0, waw)
	rates := hourly(start, 0.95, 1.2, 1.2, 1.2, 0.5)
	prev := &Schedule{Slots: []ScheduleSlot{{Date: "2026-12-15", Periods: []SchedulePeriod{
		{Start: start, End: start.Add(time.Hour), Power: 10800, Price: 0.95, Source: sourceAuto, Reason: ReasonNeeded},
	}}}}
	in := baseInput(start.Add(20*time.Minute), rates, 75)
	in.PluggedNow, in.PlugUnknown, in.Prev = false, true, prev
	s, _ := Plan(in)
	require.NotNil(t, s)
	assert.Contains(t, starts(s), 3)
}

// Tomorrow's prices published: the signature changes, so windows that have
// not started are re-planned freely.
func TestPlan_PublicationReplans(t *testing.T) {
	now := time.Date(2026, 12, 16, 9, 28, 0, 0, waw)
	today := hourly(time.Date(2026, 12, 16, 0, 0, 0, 0, waw), 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0,
		1.04, 1.04, 1.1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.5, 1.4, 1.3, 1.2, 1.1, 1.1)
	in := baseInput(now, today, 50)
	in.PluggedNow = false
	before, _ := Plan(in)
	require.NotNil(t, before)

	tomorrow := hourly(time.Date(2026, 12, 17, 0, 0, 0, 0, waw), 0.95, 0.91, 0.91, 0.93, 0.97, 1.0, 1.1)
	in.Rates = append(append([]tariff.Rate{}, today...), tomorrow...)
	in.Prev = before
	after, _ := Plan(in)
	require.NotNil(t, after)
	assert.NotEqual(t, before.Sig, after.Sig)
	assert.False(t, after.Sticky)
	assert.Less(t, after.Cost, before.Cost, "night hours are cheaper than the daytime ones planned before")
}

// A 07:30 departure: the 07:00 hour only counts half.
func TestPlan_PartialHourAtDeadline(t *testing.T) {
	now := time.Date(2026, 12, 16, 5, 0, 0, 0, waw)
	rates := hourly(now, 1.5, 1.5, 0.2) // 05, 06, 07 (07:00 is cheapest)
	in := baseInput(now, rates, 60)     // 20% of 52 / 0.9 = 11.6 kWh, about 1.07 h
	in.DepartureM, in.Safe = 30, 70
	s, mode := Plan(in)
	require.NotNil(t, s)
	assert.Equal(t, ModeCharge, mode)
	assert.Contains(t, starts(s), 7)
	assert.Len(t, starts(s), 2, "07:00-07:30 gives only 5.4 kWh: one more hour is needed")
}

func TestPlan_UnknownSoCIsNotAnEmergency(t *testing.T) {
	now, rates := eveningRates()
	in := baseInput(now, rates, 0)
	in.SoCUnknown = true
	_, mode := Plan(in)
	assert.NotEqual(t, ModeFloor, mode)
}

func TestPlan_FloorChargesOnlyToFloorPlus10AtAnyPrice(t *testing.T) {
	now, rates := eveningRates()
	s, mode := Plan(baseInput(now, rates, 10))
	require.NotNil(t, s)
	assert.Equal(t, ModeFloor, mode)
	floor := 0
	for _, p := range s.ActivePeriods() {
		if p.Reason == ReasonFloor {
			floor++
		}
	}
	assert.Equal(t, 1, floor, "15 points (8.7 kWh) fit in the first hour; the rest goes to cheap hours")
}

func TestPlan_ShortfallReported(t *testing.T) {
	now := time.Date(2026, 12, 16, 5, 0, 0, 0, waw)
	s, _ := Plan(baseInput(now, hourly(now, 1.0, 1.0), 20)) // needs 34.7 kWh, 2 h give 21.6
	require.NotNil(t, s)
	assert.InDelta(t, 13.1, s.ShortfallKWh, 0.05)
}

// The next planned start is frozen 10 minutes before it: a cheaper hour
// found at the last minute does not move it.
func TestPlan_NextStartFrozenJustBeforeIt(t *testing.T) {
	start := time.Date(2026, 12, 16, 1, 0, 0, 0, waw)
	rates := hourly(start, 0.95, 1.2, 1.2, 0.50, 1.2)
	prev := &Schedule{Slots: []ScheduleSlot{{Date: "2026-12-16", Periods: []SchedulePeriod{
		{Start: start, End: start.Add(time.Hour), Power: 10800, Price: 0.95, Source: sourceAuto, Reason: ReasonNeeded},
	}}}}
	in := baseInput(start.Add(-5*time.Minute), rates, 75)
	in.Safe, in.Prev = 80, prev // 5 points: one hour; 04:00 is now cheaper
	s, _ := Plan(in)
	require.NotNil(t, s)
	assert.Contains(t, starts(s), 1, "01:00 starts in 5 minutes: kept")

	in.Now = start.Add(-30 * time.Minute) // well before: free to move
	s, _ = Plan(in)
	require.NotNil(t, s)
	assert.Equal(t, []int{4}, starts(s))
}
