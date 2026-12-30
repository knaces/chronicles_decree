package provider

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// today is the calendar day the count runs on, where the server is.
func (m *Manager) today() string { return m.clock().Local().Format("2006-01-02") }

// countMade adds pictures or tracks to today's count of a connection. Only one
// day is kept: the first of a new day starts over.
func (m *Manager) countMade(ctx context.Context, connectionID string, n int) error {
	return m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO made_day (connection_id, day, count)
			SELECT id, ?, ? FROM connection WHERE id = ?
			ON CONFLICT (connection_id) DO UPDATE SET
				count = CASE WHEN day = excluded.day THEN count ELSE 0 END + excluded.count, day = excluded.day`,
			m.today(), n, connectionID)
		return err
	})
}

// MadeToday returns how many pictures or tracks a connection made today, however they
// were asked for, and its daily maximum (0 = none).
func (m *Manager) MadeToday(ctx context.Context, connectionID string) (count, limit int, err error) {
	conn, err := m.GetConnection(ctx, connectionID)
	if err != nil {
		return 0, 0, err
	}
	var daily *int
	switch conn.Type {
	case "image":
		opts, oerr := imageOptionsForConnection(conn)
		daily, err = opts.DailyMax, oerr
	case "music":
		opts, oerr := musicOptions(conn)
		daily, err = opts.DailyMax, oerr
	}
	if err != nil {
		return 0, 0, err
	}
	if daily != nil {
		limit = *daily
	}
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		err := tx.QueryRow(ctx, `SELECT count FROM made_day WHERE connection_id = ? AND day = ?`, connectionID, m.today()).Scan(&count)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil {
		return 0, 0, apperr.Internal(err)
	}
	return count, limit, nil
}
