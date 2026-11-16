package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
)

// NextPartyID reserves a monotonic party member id for this chat.
func (m *Manager) NextPartyID(ctx context.Context, chatID int64) (int64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("storage: party id begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	var maxID int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id), 0) FROM party`).Scan(&maxID); err != nil {
		return 0, fmt.Errorf("storage: party max id: %w", err)
	}
	var raw sql.NullString
	err = tx.QueryRowContext(ctx,
		`SELECT value FROM universe_settings WHERE type='config' AND key='party.next_id'`).
		Scan(&raw)
	next := int64(1)
	if err == nil && raw.Valid {
		if parsed, parseErr := strconv.ParseInt(raw.String, 10, 64); parseErr == nil && parsed > next {
			next = parsed
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("storage: read party next id: %w", err)
	}
	if next <= maxID {
		next = maxID + 1
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', 'party.next_id', ?)
		 ON CONFLICT(type, key) DO UPDATE SET value=excluded.value`,
		strconv.FormatInt(next+1, 10),
	); err != nil {
		return 0, fmt.Errorf("storage: reserve party id: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: party id commit: %w", err)
	}
	return next, nil
}
