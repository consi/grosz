package scheduler

import (
	"errors"
	"sync"
	"time"

	"github.com/lorenzodonini/ocpp-go/ocpp1.6/types"
)

// fakeZappi behaves like the live Zappi behind the myenergi cloud, as
// observed Nov-Dec 2026 (see the 2026-12-16 investigation):
//   - F1: a profile with a 0 W period before a charge period is refused
//     ("InternalError - Not enough slots"); [0] and [P, 0] are accepted;
//   - F2/F3: the stored profile is followed on its own: a 0 limit holds
//     (SuspendedEVSE, Offered 0), validTo expiry or the end of a 0 period
//     resumes; no active profile means full power;
//   - F4: RemoteStart from Preparing opens a transaction (charging or held);
//   - F5: RemoteStop while charging parks the connector in Finishing, where
//     RemoteStart is rejected; RemoteStop of a held session does nothing;
//   - F6: ClearChargingProfile is accepted and changes nothing;
//   - a reconnect gets it out of Finishing (2026-11-16).
//
// Time comes from timeNow (tests drive it with withNow).
type fakeZappi struct {
	mu        sync.Mutex
	connected bool
	plugged   bool
	finishing bool
	txnID     int
	nextTxn   int
	carFull   bool

	profile *types.ChargingProfile

	sets, refused, clears, starts, stops, reconnects int
	sent                                             []*types.ChargingProfile
}

func newFakeZappi() *fakeZappi { return &fakeZappi{connected: true, nextTxn: 100} }

var errNotEnoughSlots = errors.New("ocpp message (1): InternalError - Not enough slots")

// limitAt is the charger's own view: -1 = no active profile (full power).
func (z *fakeZappi) limitAt(t time.Time) float64 {
	p := z.profile
	if p == nil || p.ChargingSchedule == nil {
		return -1
	}
	if p.ValidFrom != nil && t.Before(p.ValidFrom.Time) {
		return -1
	}
	if p.ValidTo != nil && !t.Before(p.ValidTo.Time) {
		return -1
	}
	start := p.ChargingSchedule.StartSchedule.Time
	lim := -1.0
	for _, per := range p.ChargingSchedule.ChargingSchedulePeriod {
		if !t.Before(start.Add(time.Duration(per.StartPeriod) * time.Second)) {
			lim = per.Limit
		}
	}
	return lim
}

func (z *fakeZappi) allowsNow() bool { return z.limitAt(timeNow()) != 0 }

func (z *fakeZappi) ConnectorStatus(cpID string, connectorID int) (string, int, bool) {
	z.mu.Lock()
	defer z.mu.Unlock()
	switch {
	case !z.connected:
		return "", 0, false
	case !z.plugged:
		return "Available", 0, true
	case z.finishing:
		return "Finishing", 0, true
	case z.txnID == 0:
		return "Preparing", 0, true
	case !z.allowsNow():
		return "SuspendedEVSE", z.txnID, true
	case z.carFull:
		return "SuspendedEV", z.txnID, true
	}
	return "Charging", z.txnID, true
}

func (z *fakeZappi) Telemetry(cpID string, connectorID int) Telemetry {
	z.mu.Lock()
	defer z.mu.Unlock()
	if z.txnID == 0 {
		return Telemetry{}
	}
	now := timeNow()
	t := Telemetry{OfferedAt: now, PowerAt: now}
	if z.allowsNow() {
		t.OfferedA = 16
		if !z.carFull {
			t.PowerW = 10800
		}
	}
	return t
}

func (z *fakeZappi) SetChargingProfile(cpID string, connectorID int, p *types.ChargingProfile) error {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.sets++
	sawZero := false
	for _, per := range p.ChargingSchedule.ChargingSchedulePeriod {
		if per.Limit == 0 {
			sawZero = true
		} else if sawZero {
			z.refused++
			return errNotEnoughSlots
		}
	}
	z.profile = p
	z.sent = append(z.sent, p)
	return nil
}

func (z *fakeZappi) ClearChargingProfile(cpID string) error {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.clears++ // accepted, the slot stays (F6)
	return nil
}

func (z *fakeZappi) RemoteStartTransaction(cpID, idTag string, connectorID int) error {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.starts++
	if !z.plugged || z.finishing || z.txnID != 0 {
		return errors.New("RemoteStartTransaction: Rejected")
	}
	z.nextTxn++
	z.txnID = z.nextTxn
	return nil
}

func (z *fakeZappi) RemoteStopTransaction(cpID string, txnID int) error {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.stops++
	if z.txnID == txnID && z.allowsNow() {
		z.txnID = 0
		z.finishing = true
	}
	return nil // accepted either way (F5: a held session ignores it)
}

func (z *fakeZappi) Reconnect(cpID string) error {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.reconnects++
	z.finishing = false
	return nil
}

func (z *fakeZappi) plugIn() {
	z.mu.Lock()
	z.plugged, z.finishing = true, false
	z.mu.Unlock()
}

func (z *fakeZappi) charging() bool {
	st, _, _ := z.ConnectorStatus("CP001", 1)
	return st == "Charging"
}

// installHold puts a leftover 0 W hold on the charger (as grosz v0.5.0 did
// after every session).
func (z *fakeZappi) installHold(from, to time.Time) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.profile = &types.ChargingProfile{
		ChargingProfileId: 1, ChargingProfilePurpose: types.ChargingProfilePurposeTxDefaultProfile,
		ChargingProfileKind: types.ChargingProfileKindAbsolute,
		ValidFrom:           types.NewDateTime(from), ValidTo: types.NewDateTime(to),
		ChargingSchedule: &types.ChargingSchedule{StartSchedule: types.NewDateTime(from),
			ChargingRateUnit:       types.ChargingRateUnitWatts,
			ChargingSchedulePeriod: []types.ChargingSchedulePeriod{{StartPeriod: 0, Limit: 0}}},
	}
}

func (z *fakeZappi) counts() (sets, refused, clears, starts, stops int) {
	z.mu.Lock()
	defer z.mu.Unlock()
	return z.sets, z.refused, z.clears, z.starts, z.stops
}
