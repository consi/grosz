package store

import (
	"fmt"
	"time"

	"github.com/consi/grosz/internal/events"
)

// PlannedWindow is a charging window the planner had scheduled at the moment
// it started. Kept so the price chart can show what was planned in the past.
type PlannedWindow struct {
	Start  time.Time `json:"start"`
	End    time.Time `json:"end"`
	Power  float64   `json:"power"`
	Source string    `json:"source,omitempty"`
	Reason string    `json:"reason,omitempty"`
}

// RecordPlannedWindow stores a started window, or updates its end and details
// when the plan changed while it was running. created reports a first insert.
func (s *Store) RecordPlannedWindow(w PlannedWindow) (created bool, err error) {
	start := w.Start.UTC().Format(time.RFC3339)
	var n int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM plan_history WHERE start_time = ?`, start).Scan(&n); err != nil {
		return false, fmt.Errorf("query plan history: %w", err)
	}
	_, err = s.db.Exec(
		`INSERT INTO plan_history (start_time, end_time, power_w, source, reason) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(start_time) DO UPDATE SET end_time = excluded.end_time, power_w = excluded.power_w,
		   source = excluded.source, reason = excluded.reason`,
		start, w.End.UTC().Format(time.RFC3339), w.Power, w.Source, w.Reason,
	)
	if err != nil {
		return false, fmt.Errorf("record planned window: %w", err)
	}
	return n == 0, nil
}

// TrimPlannedWindows ends, at `now`, every stored window that is still open
// but is not among the starts the current plan still holds (it was removed or
// blocked mid-way). Returns how many were trimmed.
func (s *Store) TrimPlannedWindows(now time.Time, keepStarts []time.Time) (int64, error) {
	nowStr := now.UTC().Format(time.RFC3339)
	query := `UPDATE plan_history SET end_time = ? WHERE end_time > ? AND start_time < ?`
	args := []any{nowStr, nowStr, nowStr}
	for _, k := range keepStarts {
		query += ` AND start_time != ?`
		args = append(args, k.UTC().Format(time.RFC3339))
	}
	res, err := s.db.Exec(query, args...)
	if err != nil {
		return 0, fmt.Errorf("trim planned windows: %w", err)
	}
	n, _ := res.RowsAffected()
	return n, nil
}

// PlannedWindows returns stored windows overlapping [from, to), oldest first.
func (s *Store) PlannedWindows(from, to time.Time) ([]PlannedWindow, error) {
	rows, err := s.db.Query(
		`SELECT start_time, end_time, power_w, source, reason FROM plan_history
		 WHERE start_time < ? AND end_time > ? ORDER BY start_time ASC`,
		to.UTC().Format(time.RFC3339), from.UTC().Format(time.RFC3339),
	)
	if err != nil {
		return nil, fmt.Errorf("query plan history: %w", err)
	}
	defer func() { _ = rows.Close() }()

	out := make([]PlannedWindow, 0)
	for rows.Next() {
		var w PlannedWindow
		var startStr, endStr string
		if err := rows.Scan(&startStr, &endStr, &w.Power, &w.Source, &w.Reason); err != nil {
			return nil, fmt.Errorf("scan plan history: %w", err)
		}
		w.Start, _ = time.Parse(time.RFC3339, startStr)
		w.End, _ = time.Parse(time.RFC3339, endStr)
		out = append(out, w)
	}
	return out, rows.Err()
}

// PurgePlanHistory removes windows that ended before the cutoff.
func (s *Store) PurgePlanHistory(before time.Time) error {
	res, err := s.db.Exec(`DELETE FROM plan_history WHERE end_time < ?`, before.UTC().Format(time.RFC3339))
	if err != nil {
		return err
	}
	emitPurgeBefore(s, events.ActionPurgePlanHistory, before, res)
	return nil
}
