package store

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPlanHistoryRecordUpdateTrimPurge(t *testing.T) {
	s := testStore(t)
	now := time.Now().UTC().Truncate(time.Second)
	running := PlannedWindow{Start: now.Add(-30 * time.Minute), End: now.Add(time.Hour), Power: 10800, Reason: "cheapest"}
	done := PlannedWindow{Start: now.Add(-5 * time.Hour), End: now.Add(-3 * time.Hour), Power: 10800, Source: "user_force"}

	created, err := s.RecordPlannedWindow(running)
	require.NoError(t, err)
	assert.True(t, created)
	created, err = s.RecordPlannedWindow(done)
	require.NoError(t, err)
	assert.True(t, created)

	// The same start again updates the row instead of adding one.
	running.End = now.Add(2 * time.Hour)
	created, err = s.RecordPlannedWindow(running)
	require.NoError(t, err)
	assert.False(t, created)

	got, err := s.PlannedWindows(now.Add(-24*time.Hour), now.Add(24*time.Hour))
	require.NoError(t, err)
	require.Len(t, got, 2)
	assert.Equal(t, done.Start, got[0].Start)
	assert.Equal(t, "user_force", got[0].Source)
	assert.Equal(t, now.Add(2*time.Hour), got[1].End)

	// Still in the plan: untouched. Gone from the plan: ends now; finished rows stay.
	n, err := s.TrimPlannedWindows(now, []time.Time{running.Start})
	require.NoError(t, err)
	assert.EqualValues(t, 0, n)
	n, err = s.TrimPlannedWindows(now, nil)
	require.NoError(t, err)
	assert.EqualValues(t, 1, n)
	got, _ = s.PlannedWindows(now.Add(-24*time.Hour), now.Add(24*time.Hour))
	assert.Equal(t, now, got[1].End)
	assert.Equal(t, done.End, got[0].End)

	require.NoError(t, s.PurgePlanHistory(now.Add(-time.Hour)))
	got, _ = s.PlannedWindows(now.Add(-24*time.Hour), now.Add(24*time.Hour))
	require.Len(t, got, 1)
	assert.Equal(t, running.Start, got[0].Start)
}
