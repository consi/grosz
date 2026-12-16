package scheduler

import (
	"crypto/sha256"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/consi/grosz/internal/store"
	"github.com/consi/grosz/internal/tariff"
)

// Plan modes, exposed to the UI so it can explain what the planner is doing.
const (
	ModeCharge  = "charge"  // reaching the target before the next departure
	ModeWait    = "wait"    // SoC is safe: using the cheapest hours up to a day later
	ModeTrip    = "trip"    // car limit raised above the normal target: ready by the trip time
	ModeFloor   = "floor"   // below the floor: charging as soon as possible
	ModeFull    = "full"    // target reached; only negative / cheap-fill hours remain
	ModePaused  = "paused"  // automatic planning paused by the user
	ModeNoRates = "noRates" // no price data
)

// Period reasons.
const (
	ReasonNeeded    = "needed"    // required to reach the target by departure
	ReasonCheapest  = "cheapest"  // waiting mode: cheapest hours within ~a day
	ReasonTrip      = "trip"      // required for the trip target
	ReasonFloor     = "floor"     // battery below floor
	ReasonNegative  = "negative"  // negative price: paid to charge
	ReasonCheapFill = "cheapFill" // very cheap hour: fill above the normal target
	ReasonManual    = "manual"    // user force window
)

// usableProbability is the minimum historical plugged-in share for a future
// hour to be planned on when the car is not plugged in now.
const usableProbability = 0.3

// gapFillPLN is the most a plan may pay extra to close a one-hour gap
// between two charging hours (fewer pauses / profile periods).
const gapFillPLN = 1.0

// stickyPLN: keep the previous plan unless the new one is cheaper by more.
// Raised from 1 PLN: a new plan may need a Zappi profile write, which is
// scarce (~1/hour) and can strand a session when refused.
const stickyPLN = 2.0

// PlanInput is everything the planner needs. Pure data, no store access.
type PlanInput struct {
	Now        time.Time
	Loc        *time.Location
	Rates      []tariff.Rate
	SoC        float64 // %
	SoCUnknown bool    // never read from the car: plan as "must charge", not as an emergency
	BatteryKWh float64
	Efficiency float64 // battery kWh gained per wall kWh
	PowerW     float64

	NormalTarget float64   // % the car normally charges to (80)
	CarLimit     float64   // % charge limit currently set in the car (0 = unknown)
	FillRaised   bool      // CarLimit was raised by grosz for a cheap fill, not by the user
	TripReadyBy  time.Time // zero = next departure

	Floor          float64 // %
	Safe           float64 // %
	DepartureH     int
	DepartureM     int
	MaxPrice       float64 // PLN/kWh, 0 = none; ignored when charging is required
	CheapFillPrice float64 // PLN/kWh, <= 0 disables positive cheap fill
	CheapFillSoC   float64 // % cap for cheap fill; <= NormalTarget disables filling above it

	PluggedNow  bool
	PlugUnknown bool               // charger offline: plug state not known (assume plugged for commitments)
	PlugPattern map[[2]int]float64 // (weekday, hour) -> share plugged; empty = unknown
	DailyKWh    float64            // expected battery kWh used per day

	Forces []store.ScheduleOverride
	Blocks []store.ScheduleOverride
	Paused bool

	Prev *Schedule // previous plan, for stickiness
}

type cand struct {
	start, end time.Time
	price      float64
	hours      float64 // usable hours from now
}

// Plan computes the charging plan. Returns nil when nothing is planned;
// the mode is then still reported via the second return value.
func Plan(in PlanInput) (*Schedule, string) {
	if in.Loc == nil {
		in.Loc = time.Local
	}
	if in.Efficiency <= 0 {
		in.Efficiency = 0.9
	}
	if in.SoCUnknown && in.SoC <= 0 {
		// Unknown is not empty: plan to reach the target by departure at the
		// cheapest prices instead of charging ASAP at any price.
		in.SoC = math.Max(in.Floor, in.Safe-1)
	}
	now := in.Now
	kw := in.PowerW / 1000
	d1 := nextDeadlineAfter(now, in.DepartureH, in.DepartureM, in.Loc)

	// Target: normal, a lowered car limit, or a trip (limit raised by the user).
	target := in.NormalTarget
	trip := false
	if in.CarLimit > 0 && !in.FillRaised {
		if in.CarLimit > in.NormalTarget+0.5 {
			target, trip = in.CarLimit, true
		} else if in.CarLimit < in.NormalTarget {
			target = in.CarLimit
		}
	}
	readyBy := d1
	if trip && in.TripReadyBy.After(now) {
		readyBy = in.TripReadyBy
	}

	forcePeriods := buildForcePeriods(in.Forces, in.Rates)
	for i := range forcePeriods {
		forcePeriods[i].Reason = ReasonManual
	}

	// Candidate hours: future, with blocks and force windows carved out.
	var known time.Time
	var cands []cand
	carve := append(append([]store.ScheduleOverride{}, in.Blocks...), in.Forces...)
	for _, r := range fragmentRates(in.Rates, carve) {
		if r.End.After(known) {
			known = r.End
		}
		if !r.End.After(now) {
			continue
		}
		s := r.Start
		if now.After(s) {
			s = now
		}
		cands = append(cands, cand{start: r.Start, end: r.End, price: r.Price, hours: r.End.Sub(s).Hours()})
	}
	candAt := make(map[int64]cand, len(cands))
	for _, c := range cands {
		candAt[c.start.Unix()] = c
	}

	stayUntil := d1
	if lim := now.Add(12 * time.Hour); lim.Before(stayUntil) {
		stayUntil = lim
	}
	usable := func(c cand) bool {
		if in.PluggedNow && c.start.Before(stayUntil) {
			return true
		}
		if len(in.PlugPattern) == 0 {
			return true // no history yet: don't restrict
		}
		lt := c.start.In(in.Loc)
		return in.PlugPattern[[2]int{int(lt.Weekday()), lt.Hour()}] >= usableProbability
	}
	// hoursBefore is the usable part of c that ends by the deadline.
	hoursBefore := func(c cand, deadline time.Time) float64 {
		end := c.end
		if deadline.Before(end) {
			end = deadline
		}
		s := c.start
		if now.After(s) {
			s = now
		}
		return math.Max(0, end.Sub(s).Hours())
	}

	wallFor := func(socTo float64) float64 {
		return math.Max(0, (socTo-in.SoC)/100*in.BatteryKWh/in.Efficiency)
	}
	need := math.Max(0, wallFor(target)-forceEnergyBetween(forcePeriods, now, readyBy))

	selected := map[time.Time]SchedulePeriod{}
	add := func(c cand, reason string, fill float64) {
		if p, ok := selected[c.start]; ok {
			if fill > p.FillSoC {
				p.FillSoC = fill
				selected[c.start] = p
			}
			return
		}
		if c.price < 0 && reason != ReasonFloor {
			reason = ReasonNegative
		}
		selected[c.start] = SchedulePeriod{Start: c.start, End: c.end, Power: in.PowerW, Price: c.price,
			Source: sourceAuto, Reason: reason, FillSoC: fill}
	}

	// The hour in progress is committed: while the car is (or may be)
	// plugged in, a planned hour that has started stays in the plan, so
	// charging is not paused mid-hour because SoC or the shrinking current
	// hour nudged the cheapest-N choice (11-22, 12-01, 12-08, 12-11, 12-15).
	// Later hours stay free to move, e.g. when tomorrow's prices arrive. A
	// block over it cuts it (the hour is no longer a candidate); reaching
	// the target releases it. Replay Apr-Dec 2026, live settings: +1.5 %
	// cost, no dropped hours (31 before), 3 h below 20 % SoC (8 before).
	committed := map[int64]bool{}
	var commit []SchedulePeriod
	if (in.PluggedNow || in.PlugUnknown) && !in.Paused && need >= 0.5 {
		commit = activeAutoWindow(in.Prev, now)
	}

	mode := ModeCharge
	var shortDeadline time.Time
	switch {
	case len(cands) == 0 && len(forcePeriods) == 0:
		return nil, ModeNoRates
	case in.Paused:
		mode = ModePaused
	case need < 0.5:
		mode = ModeFull
	default:
		floor := in.SoC < in.Floor
		risky := in.SoC-in.DailyKWh/in.BatteryKWh*100 < in.Floor+10
		// Once a plugged-in car is charging toward the target, don't flip to
		// "wait" when SoC crosses Safe mid-session: that re-plans and
		// interrupts charging.
		latched := in.PluggedNow && in.Prev != nil && in.Prev.Mode == ModeCharge
		must := floor || in.SoC < in.Safe || trip || risky || latched
		deadline := readyBy
		reason := ReasonNeeded
		left := need
		switch {
		case floor:
			// Emergency: up to floor+10 as soon as possible at any price;
			// the rest by the normal must-charge rule below.
			mode = ModeFloor
			asap := math.Min(need, wallFor(math.Min(target, in.Floor+10)))
			for _, c := range cands { // chronological
				if asap <= 1e-6 {
					break
				}
				if h := hoursBefore(c, deadline); h > 0 && usable(c) {
					add(c, ReasonFloor, 0)
					asap -= kw * h
					left -= kw * h
				}
			}
		case trip:
			mode, reason = ModeTrip, ReasonTrip
		case !must:
			mode, reason = ModeWait, ReasonCheapest
			deadline = addDays(d1, 1)
			if known.Before(deadline) {
				deadline = known
			}
			left = math.Max(0, wallFor(target)-forceEnergyBetween(forcePeriods, now, deadline))
		}
		shortDeadline = deadline
		for _, p := range commit {
			c, ok := candAt[p.Start.Unix()]
			if !ok {
				continue // blocked or no longer priced: cut there
			}
			if _, dup := selected[c.start]; !dup {
				add(c, p.Reason, p.FillSoC)
				left -= kw * hoursBefore(c, deadline)
			}
			committed[c.start.Unix()] = true
		}
		var pool []cand
		for _, c := range cands {
			if _, ok := selected[c.start]; ok || hoursBefore(c, deadline) <= 0 || !usable(c) {
				continue
			}
			if !must && in.MaxPrice > 0 && c.price > in.MaxPrice {
				continue
			}
			pool = append(pool, c)
		}
		sort.SliceStable(pool, func(i, j int) bool {
			if pool[i].price != pool[j].price {
				return pool[i].price < pool[j].price
			}
			return pool[i].start.Before(pool[j].start)
		})
		for _, c := range pool {
			if left <= 1e-6 {
				break
			}
			add(c, reason, 0)
			left -= kw * hoursBefore(c, deadline)
		}
		// Charging is required but the usual plug-in hours don't cover it:
		// plan the cheapest remaining hours anyway (re-planned with the real
		// hours once the car is plugged in) rather than showing nothing.
		if must && left > 1e-6 {
			var rest []cand
			for _, c := range cands {
				if _, ok := selected[c.start]; ok || hoursBefore(c, deadline) <= 0 {
					continue
				}
				rest = append(rest, c)
			}
			sort.SliceStable(rest, func(i, j int) bool { return rest[i].price < rest[j].price })
			for _, c := range rest {
				if left <= 1e-6 {
					break
				}
				add(c, reason, 0)
				left -= kw * hoursBefore(c, deadline)
			}
		}
		gapFill(selected, cands, kw, committed)
	}

	// Negative prices: always charge up to the target, most negative first,
	// leaving room for better hours later (counting driving before them).
	if mode != ModePaused {
		addRanked(cands, usable, func(c cand) bool { return c.price < 0 }, now, in, wallFor(target), kw, selected,
			func(c cand) { add(c, ReasonNegative, 0) })
		// Cheap fill above the normal target.
		if in.CheapFillPrice > 0 && in.CheapFillSoC > target {
			addRanked(cands, usable, func(c cand) bool { return c.price <= in.CheapFillPrice }, now, in,
				wallFor(in.CheapFillSoC), kw, selected,
				func(c cand) { add(c, ReasonCheapFill, in.CheapFillSoC) })
		}
	}

	auto := make([]SchedulePeriod, 0, len(selected))
	for _, p := range selected {
		auto = append(auto, p)
	}
	sort.Slice(auto, func(i, j int) bool { return auto[i].Start.Before(auto[j].Start) })

	sig := planSignature(in, target, mode, known)
	price := make(map[int64]float64, len(cands))
	for _, c := range cands {
		price[c.start.Unix()] = c.price
	}
	sticky := false
	if keep := stickyPrev(in, auto, sig, need, kw, now, price); keep != nil {
		auto, sticky = keep, true
	}

	// Shortfall: energy planned before the deadline vs the need, when
	// charging is required (the plan already took every usable hour).
	shortfall := 0.0
	if !shortDeadline.IsZero() && mode != ModeWait {
		planned := forceEnergyBetween(forcePeriods, now, shortDeadline)
		for _, p := range auto {
			if c, ok := candAt[p.Start.Unix()]; ok {
				planned += kw * hoursBefore(c, shortDeadline)
			}
		}
		if planned+0.05 < need {
			shortfall = need - planned
		}
	}

	all := append(auto, forcePeriods...)
	if len(all) == 0 {
		return nil, mode
	}
	sched := assembleSchedule(all, in.DepartureH, in.DepartureM, in.Loc, kw)
	sched.Mode = mode
	sched.Target = target
	sched.ReadyBy = readyBy
	sched.NeedKWh = math.Round(need*10) / 10
	sched.Sig = sig
	sched.Sticky = sticky
	sched.Committed = len(committed) > 0
	sched.ShortfallKWh = math.Round(shortfall*10) / 10
	return sched, mode
}

// commitFreeze: an automatic hour that starts this soon is frozen like the
// hour in progress, so the next planned start never moves at the last
// minute (the charger is about to resume on its own at that time).
const commitFreeze = 10 * time.Minute

// activeAutoWindow returns the previous plan's automatic period that
// contains now (the hour in progress) or starts within commitFreeze.
func activeAutoWindow(prev *Schedule, now time.Time) []SchedulePeriod {
	if prev == nil {
		return nil
	}
	var auto []SchedulePeriod
	for _, p := range prev.ActivePeriods() {
		if !p.IsForce() && p.Power > 0 {
			auto = append(auto, p)
		}
	}
	sort.Slice(auto, func(i, j int) bool { return auto[i].Start.Before(auto[j].Start) })
	at := -1
	for i, p := range auto {
		if p.Start.Sub(now) < commitFreeze && now.Before(p.End) {
			at = i
			break
		}
	}
	if at < 0 {
		return nil
	}
	return []SchedulePeriod{auto[at]}
}

// addDays moves t by n calendar days, keeping the wall-clock time (DST-safe).
func addDays(t time.Time, n int) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day()+n, t.Hour(), t.Minute(), t.Second(), t.Nanosecond(), t.Location())
}

// addRanked takes matching hours, best (cheapest) first, while they fit the
// headroom to `roomKWh` plus the driving expected before each hour.
func addRanked(cands []cand, usable func(cand) bool, match func(cand) bool, now time.Time, in PlanInput,
	roomKWh, kw float64, selected map[time.Time]SchedulePeriod, take func(cand)) {
	var pool []cand
	for _, c := range cands {
		if c.hours > 0 && match(c) && usable(c) {
			pool = append(pool, c)
		}
	}
	sort.SliceStable(pool, func(i, j int) bool { return pool[i].price < pool[j].price })
	// Energy already planned uses up the headroom first.
	used := 0.0
	for _, p := range selected {
		s := p.Start
		if now.After(s) {
			s = now
		}
		used += kw * math.Max(0, p.End.Sub(s).Hours())
	}
	for _, c := range pool {
		if _, ok := selected[c.start]; ok {
			take(c) // may upgrade the fill cap; no extra energy
			continue
		}
		extra := in.DailyKWh / in.Efficiency * math.Max(0, c.start.Sub(now).Hours()/24)
		if used >= roomKWh+extra-1e-6 {
			continue
		}
		used += kw * c.hours
		take(c)
	}
}

// gapFill closes one-hour gaps between charging hours when that costs at
// most gapFillPLN: it moves one selected hour (either neighbour of the gap or
// the most expensive elsewhere) into the gap, keeping the energy the same,
// and only accepts swaps that reduce the number of separate blocks.
func gapFill(selected map[time.Time]SchedulePeriod, cands []cand, kw float64, fixed map[int64]bool) {
	byStart := map[time.Time]cand{}
	for _, c := range cands {
		byStart[c.start] = c
	}
	blocks := func(m map[time.Time]SchedulePeriod) int {
		n := 0
		for t := range m {
			if _, prev := m[t.Add(-time.Hour)]; !prev {
				n++
			}
		}
		return n
	}
	for iter := 0; iter < 6; iter++ {
		var starts []time.Time
		for t := range selected {
			starts = append(starts, t)
		}
		sort.Slice(starts, func(i, j int) bool { return starts[i].Before(starts[j]) })
		before := blocks(selected)
		bestDelta := math.Inf(1)
		var bestOut, bestGap time.Time
		for i := 0; i+1 < len(starts); i++ {
			a, b := starts[i], starts[i+1]
			if b.Sub(a) != 2*time.Hour {
				continue
			}
			// No plug-in check: charging on both sides means the car is
			// plugged in during the gap too.
			gap, ok := byStart[a.Add(time.Hour)]
			if !ok {
				continue
			}
			for _, out := range starts {
				r := selected[out].Reason
				if r == ReasonNegative || r == ReasonManual || r == ReasonFloor || fixed[out.Unix()] {
					continue
				}
				delta := (gap.price - selected[out].Price) * kw
				if delta > gapFillPLN || delta >= bestDelta {
					continue
				}
				trial := map[time.Time]SchedulePeriod{}
				for k, v := range selected {
					trial[k] = v
				}
				delete(trial, out)
				trial[gap.start] = SchedulePeriod{}
				if blocks(trial) < before {
					bestDelta, bestOut, bestGap = delta, out, gap.start
				}
			}
		}
		if bestGap.IsZero() {
			return
		}
		p := selected[bestOut]
		g := byStart[bestGap]
		delete(selected, bestOut)
		p.Start, p.End, p.Price = g.start, g.end, g.price
		selected[g.start] = p
	}
}

// stickyPrev returns the previous plan's automatic periods when inputs are
// unchanged, it still covers the need (topped up with the fresh plan's
// cheapest extra hours if the current hour's shrinking share left it short),
// and the new plan is not meaningfully cheaper. Both plans are priced at
// current prices on equal energy. This keeps the next planned start stable
// as SoC ticks.
func stickyPrev(in PlanInput, fresh []SchedulePeriod, sig string, need, kw float64, now time.Time, price map[int64]float64) []SchedulePeriod {
	if in.Prev == nil || in.Prev.Sig != sig {
		return nil
	}
	energyOf := func(p SchedulePeriod) float64 {
		start := p.Start
		if now.After(start) {
			start = now
		}
		return kw * math.Max(0, p.End.Sub(start).Hours())
	}
	var prev []SchedulePeriod
	inPrev := map[int64]bool{}
	energy := 0.0
	for _, p := range in.Prev.ActivePeriods() {
		if p.IsForce() || !p.End.After(now) {
			continue
		}
		pr, ok := price[p.Start.Unix()]
		if !ok {
			return nil // hour no longer priced / now blocked: re-plan
		}
		p.Price = pr
		prev = append(prev, p)
		inPrev[p.Start.Unix()] = true
		energy += energyOf(p)
	}
	if len(prev) == 0 {
		return nil
	}
	// Every negative / cheap-fill hour in the fresh plan must be kept.
	for _, p := range fresh {
		if (p.Reason == ReasonNegative || p.Reason == ReasonCheapFill) && !inPrev[p.Start.Unix()] {
			return nil
		}
	}
	if energy+1e-6 < need { // top up from the fresh plan, cheapest first
		extra := make([]SchedulePeriod, 0, len(fresh))
		for _, p := range fresh {
			if !inPrev[p.Start.Unix()] {
				extra = append(extra, p)
			}
		}
		sort.SliceStable(extra, func(i, j int) bool { return extra[i].Price < extra[j].Price })
		for _, p := range extra {
			if energy+1e-6 >= need {
				break
			}
			prev = append(prev, p)
			inPrev[p.Start.Unix()] = true
			energy += energyOf(p)
		}
		if energy+1e-6 < need {
			return nil
		}
	}
	if costFor(prev, need, energyOf) > costFor(fresh, need, energyOf)+stickyPLN {
		return nil
	}
	sort.Slice(prev, func(i, j int) bool { return prev[i].Start.Before(prev[j].Start) })
	return prev
}

// costFor is the cost of covering need from periods, cheapest first.
func costFor(periods []SchedulePeriod, need float64, energyOf func(SchedulePeriod) float64) float64 {
	ps := append([]SchedulePeriod(nil), periods...)
	sort.SliceStable(ps, func(i, j int) bool { return ps[i].Price < ps[j].Price })
	cost, left := 0.0, need
	for _, p := range ps {
		if left <= 1e-9 {
			break
		}
		e := math.Min(left, energyOf(p))
		cost += e * p.Price
		left -= e
	}
	return cost
}

// planSignature changes whenever an input that must re-plan from scratch
// changes (targets, mode, overrides, settings) as opposed to SoC drift.
// known is the end of the known prices: when tomorrow's prices are
// published the plan is rebuilt freely (the window in progress is kept by
// the commitment, not by stickiness).
func planSignature(in PlanInput, target float64, mode string, known time.Time) string {
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%s|%.0f|%.0f|%.0f|%.2f|%.2f|%.0f|%d:%d|%v|%d|%d|%.0f|%.1f|%v",
		mode, target, in.Floor, in.Safe, in.MaxPrice, in.CheapFillPrice, in.CheapFillSoC,
		in.DepartureH, in.DepartureM, in.Paused, in.TripReadyBy.Unix(),
		known.Unix(), in.PowerW, in.BatteryKWh, in.PluggedNow)
	for _, o := range append(append([]store.ScheduleOverride{}, in.Forces...), in.Blocks...) {
		_, _ = fmt.Fprintf(h, "|%s%d-%d", o.Kind, o.Start.Unix(), o.End.Unix())
	}
	return fmt.Sprintf("%x", h.Sum(nil)[:8])
}

// assembleSchedule groups periods into one slot per departure day.
func assembleSchedule(periods []SchedulePeriod, dh, dm int, loc *time.Location, kw float64) *Schedule {
	sort.Slice(periods, func(i, j int) bool { return periods[i].Start.Before(periods[j].Start) })
	var slots []ScheduleSlot
	idx := map[string]int{}
	for _, p := range periods {
		dl := nextDeadlineAfter(p.Start, dh, dm, loc)
		date := dl.Format("2006-01-02")
		i, ok := idx[date]
		if !ok {
			slots = append(slots, ScheduleSlot{Date: date, Deadline: dl})
			i = len(slots) - 1
			idx[date] = i
		}
		slots[i].Periods = append(slots[i].Periods, p)
	}
	s := &Schedule{Slots: slots}
	var cost, energy float64
	for i := range s.Slots {
		recalcSlotTotals(&s.Slots[i])
		cost += s.Slots[i].Cost
		energy += s.Slots[i].Energy
		if s.Slots[i].Deadline.After(s.Deadline) {
			s.Deadline = s.Slots[i].Deadline
		}
	}
	s.Cost = math.Round(cost*100) / 100
	s.Energy = math.Round(energy*100) / 100
	return s
}
