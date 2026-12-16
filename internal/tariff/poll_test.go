package tariff

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

func TestNextRatesPoll(t *testing.T) {
	at := func(h, m int) time.Time { return time.Date(2026, 12, 16, h, m, 0, 0, warsaw) }
	assert.Equal(t, 2*time.Minute, nextRatesPoll(at(9, 0), false, false), "no rates yet")
	assert.Equal(t, time.Hour, nextRatesPoll(at(9, 0), true, false))
	assert.Equal(t, 25*time.Minute, nextRatesPoll(at(11, 30), true, false), "wake at 11:55")
	assert.Equal(t, 5*time.Minute, nextRatesPoll(at(12, 3), true, false), "publication window")
	assert.Equal(t, 15*time.Minute, nextRatesPoll(at(17, 0), true, false), "late publication")
	assert.Equal(t, time.Hour, nextRatesPoll(at(12, 3), true, true), "tomorrow known")
}

func TestTomorrowKnown(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 5, 0, 0, warsaw)
	today := []Rate{{Start: now.Add(-time.Hour), End: time.Date(2026, 12, 17, 0, 0, 0, 0, warsaw)}}
	assert.False(t, tomorrowKnown(today, now))
	both := append(today, Rate{End: time.Date(2026, 12, 18, 0, 0, 0, 0, warsaw)})
	assert.True(t, tomorrowKnown(both, now))
}
