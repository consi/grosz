package scheduler

import (
	"testing"
	"time"

	"github.com/lorenzodonini/ocpp-go/ocpp1.6/types"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// slowCharger answers SetChargingProfile / RemoteStart only when released,
// like the myenergi cloud that can take 20-50 s.
type slowCharger struct {
	mockCharger
	release chan struct{}
}

func (c *slowCharger) SetChargingProfile(cpID string, connectorID int, p *types.ChargingProfile) error {
	<-c.release
	return c.mockCharger.SetChargingProfile(cpID, connectorID, p)
}

func (c *slowCharger) RemoteStartTransaction(cpID, idTag string, connectorID int) error {
	<-c.release
	return c.mockCharger.RemoteStartTransaction(cpID, idTag, connectorID)
}

// A slow charger must not hold up the control pass, and a write in flight
// is never duplicated.
func TestAsyncOps_DoNotBlockAndAreSingleFlight(t *testing.T) {
	now := time.Now().Truncate(time.Hour)
	withNow(t, now)
	c := &slowCharger{mockCharger: mockCharger{connected: true, status: "Preparing"}, release: make(chan struct{})}
	s, st := newTestScheduler(t, &c.mockCharger)
	s.charger = c
	s.async = true
	_ = st.Set("charger.mode", "force")

	done := make(chan struct{})
	go func() {
		s.controlCharging() // profile write + RemoteStart, both pending
		s.controlCharging()
		s.applyProfile("force", nil)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("control pass blocked on the charger")
	}
	assert.True(t, s.profileInFlight.Load())
	s.mu.RLock()
	assert.Equal(t, "sending", s.lastProfileOp.Outcome)
	s.mu.RUnlock()

	close(c.release) // the charger answers
	s.opWG.Wait()
	assert.Equal(t, 1, profileCount(&c.mockCharger), "one write, not one per pass")
	assert.Equal(t, 1, c.starts, "start sent once (cooldown)")
	assert.False(t, s.profileInFlight.Load())
	require.Equal(t, "plan", s.installed().State)
	s.mu.RLock()
	assert.Equal(t, "accepted", s.lastProfileOp.Outcome)
	s.mu.RUnlock()
}
