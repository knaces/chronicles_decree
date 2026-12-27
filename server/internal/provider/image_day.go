package provider

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// imageDay is the calendar day the count runs on, where the server is.
func (m *Manager) imageDay() string { return m.clock().Local().Format("2006-01-02") }

// countImages adds pictures to today's count of a connection. Only one day is
// kept: the first picture of a new day starts over.
func (m *Manager) countImages(ctx context.Context, connectionID string, n int) error {
	return m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO image_day (connection_id, day, count)
			SELECT id, ?, ? FROM connection WHERE id = ?
			ON CONFLICT (connection_id) DO UPDATE SET
				count = CASE WHEN day = excluded.day THEN count ELSE 0 END + excluded.count, day = excluded.day`,
			m.imageDay(), n, connectionID)
		return err
	})
}

// ImagesToday returns how many pictures a connection made today, however they
// were asked for, and its daily maximum (0 = none).
func (m *Manager) ImagesToday(ctx context.Context, connectionID string) (count, limit int, err error) {
	conn, err := m.GetConnection(ctx, connectionID)
	if err != nil {
		return 0, 0, err
	}
	if conn.Type == "image" {
		opts, err := imageOptionsForConnection(conn)
		if err != nil {
			return 0, 0, err
		}
		if opts.DailyMax != nil {
			limit = *opts.DailyMax
		}
	}
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		err := tx.QueryRow(ctx, `SELECT count FROM image_day WHERE connection_id = ? AND day = ?`, connectionID, m.imageDay()).Scan(&count)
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
