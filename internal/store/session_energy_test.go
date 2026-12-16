package store

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A session open 18:00-07:00 that charged only 02:00-03:00 is priced at the
// 02:00 rate, not the 13-hour average; idle energy keeps the paused hours.
func TestSessionHourlyCost_PausedSession(t *testing.T) {
	s := testStore(t)
	day := time.Date(2026, 12, 15, 18, 0, 0, 0, time.UTC)
	var rates []Rate
	for h := 0; h < 13; h++ {
		price := 1.20
		if h == 8 { // 02:00
			price = 0.50
		}
		st := day.Add(time.Duration(h) * time.Hour)
		rates = append(rates, Rate{Start: st, End: st.Add(time.Hour), Price: price})
	}
	require.NoError(t, s.SaveRates("pstryk", rates))
	require.NoError(t, s.StartSession(Session{ChargeBox: "CP", ConnectorID: 1, TransactionID: 7, StartTime: day}))

	_, err := s.RecordSessionEnergy(7, 0, day.Add(time.Minute))
	require.NoError(t, err)
	added, err := s.RecordSessionEnergy(7, 10, day.Add(8*time.Hour+30*time.Minute))
	require.NoError(t, err)
	assert.InDelta(t, 10, added, 1e-9)
	added, err = s.RecordSessionEnergy(7, 10, day.Add(9*time.Hour)) // repeated reading
	require.NoError(t, err)
	assert.Zero(t, added)

	cost, ok := s.SessionHourlyCost(7, 10)
	require.True(t, ok)
	assert.InDelta(t, 5.0, cost, 1e-9)
	spread := s.CalculateSessionCost(day, day.Add(13*time.Hour), 10)
	assert.Greater(t, spread, 10.0, "the old method charges the evening average")

	_, ok = s.SessionHourlyCost(8, 10)
	assert.False(t, ok, "no hourly data: caller falls back")

	kwh, known, err := s.ChargedEnergy(day.Add(8*time.Hour), day.Add(9*time.Hour))
	require.NoError(t, err)
	assert.True(t, known)
	assert.InDelta(t, 10, kwh, 1e-9)

	win, err := s.nonChargingWindows(day, day.Add(13*time.Hour))
	require.NoError(t, err)
	require.Len(t, win, 2, "idle before and after the charging hour")
	assert.Equal(t, day.Add(8*time.Hour), win[0].End)
	assert.Equal(t, day.Add(9*time.Hour), win[1].Start)
}
