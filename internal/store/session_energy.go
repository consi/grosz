package store

import (
	"fmt"
	"time"
)

// hourKey is the UTC hour bucket in the same format as tariff_rates.start_time.
func hourKey(t time.Time) string {
	return t.UTC().Truncate(time.Hour).Format(time.RFC3339)
}

// RecordSessionEnergy books the energy register reading of a transaction
// (kWh since the transaction started; the Zappi register restarts at 0 per
// transaction) into hourly buckets: the part not yet booked goes into the
// hour of at. Returns the kWh added. Safe across restarts: the booked total
// is read back from the table.
func (s *Store) RecordSessionEnergy(txnID int, registerKWh float64, at time.Time) (float64, error) {
	if txnID <= 0 {
		return 0, nil
	}
	var booked float64
	if err := s.db.QueryRow(`SELECT COALESCE(SUM(kwh), 0) FROM session_energy WHERE transaction_id = ?`, txnID).Scan(&booked); err != nil {
		return 0, fmt.Errorf("booked session energy: %w", err)
	}
	delta := registerKWh - booked
	if delta <= 0.0005 {
		return 0, nil
	}
	_, err := s.db.Exec(
		`INSERT INTO session_energy (transaction_id, hour_start, kwh) VALUES (?, ?, ?)
		 ON CONFLICT(transaction_id, hour_start) DO UPDATE SET kwh = kwh + excluded.kwh`,
		txnID, hourKey(at), delta)
	if err != nil {
		return 0, fmt.Errorf("record session energy: %w", err)
	}
	return delta, nil
}

// HourEnergy is energy delivered in one hour.
type HourEnergy struct {
	Hour time.Time
	KWh  float64
}

// SessionHours returns the hourly energy of a transaction, ordered by hour.
func (s *Store) SessionHours(txnID int) ([]HourEnergy, error) {
	rows, err := s.db.Query(`SELECT hour_start, kwh FROM session_energy WHERE transaction_id = ? ORDER BY hour_start`, txnID)
	if err != nil {
		return nil, fmt.Errorf("query session hours: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []HourEnergy
	for rows.Next() {
		var h string
		var kwh float64
		if err := rows.Scan(&h, &kwh); err != nil {
			return nil, err
		}
		t, err := time.Parse(time.RFC3339, h)
		if err != nil {
			continue
		}
		out = append(out, HourEnergy{Hour: t, KWh: kwh})
	}
	return out, rows.Err()
}

// SessionHourlyCost prices a transaction's energy hour by hour at that
// hour's rate, scaled to the session's total energy. ok=false when the
// transaction has no hourly data (sessions from before the table existed).
func (s *Store) SessionHourlyCost(txnID int, totalKWh float64) (cost float64, ok bool) {
	hours, err := s.SessionHours(txnID)
	if err != nil || len(hours) == 0 {
		return 0, false
	}
	var booked, priced float64
	for _, h := range hours {
		rates, err := s.RatesForPeriod(h.Hour, h.Hour.Add(time.Hour))
		if err != nil || len(rates) == 0 {
			return 0, false
		}
		booked += h.KWh
		priced += h.KWh * rates[0].Price
	}
	if booked <= 0 {
		return 0, false
	}
	if totalKWh <= 0 {
		totalKWh = booked
	}
	return priced * totalKWh / booked, true
}

// ChargedEnergy returns the kWh delivered in hours that start within
// [start, end), and whether any transaction overlapping the range has
// hourly data at all (false means: unknown, fall back to session windows).
func (s *Store) ChargedEnergy(start, end time.Time) (kwh float64, known bool, err error) {
	err = s.db.QueryRow(
		`SELECT COALESCE(SUM(kwh), 0) FROM session_energy WHERE hour_start >= ? AND hour_start < ?`,
		hourKey(start), end.UTC().Format(time.RFC3339)).Scan(&kwh)
	if err != nil {
		return 0, false, fmt.Errorf("charged energy: %w", err)
	}
	var n int
	err = s.db.QueryRow(
		`SELECT COUNT(*) FROM session_energy se JOIN charging_sessions cs ON cs.transaction_id = se.transaction_id
		 WHERE cs.start_time < ? AND (cs.stop_time IS NULL OR cs.stop_time > ?)`,
		end.UTC().Format(time.RFC3339), start.UTC().Format(time.RFC3339)).Scan(&n)
	if err != nil {
		return kwh, false, fmt.Errorf("charged energy rows: %w", err)
	}
	return kwh, n > 0, nil
}
