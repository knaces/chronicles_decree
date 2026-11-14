// User profile repo (user table in App_Core.db). Single-row local
// profile; the user package owns semantics, this is SQL only.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// UserRecord is the single local profile row (id = 1).
type UserRecord struct {
	ID     int64
	Name   string
	Note   string
	Config string // JSON blob; user package owns its types
}

// GetUser returns the profile. A missing profile returns an empty
// record with no error (first boot before any UpdateUser).
func (m *Manager) GetUser(ctx context.Context) (UserRecord, error) {
	var u UserRecord
	var note, config sql.NullString
	err := m.core.QueryRowContext(ctx,
		`SELECT id, name, note, config FROM user WHERE id = 1`,
	).Scan(&u.ID, &u.Name, &note, &config)
	if errors.Is(err, sql.ErrNoRows) {
		return UserRecord{ID: 1}, nil
	}
	if err != nil {
		return UserRecord{}, fmt.Errorf("storage: get user: %w", err)
	}
	u.Note = note.String
	u.Config = config.String
	return u, nil
}

// UpdateUser upserts the profile row (always id = 1).
func (m *Manager) UpdateUser(ctx context.Context, u UserRecord) error {
	var note, config any
	if u.Note != "" {
		note = u.Note
	}
	if u.Config != "" {
		config = u.Config
	}
	if _, err := m.core.ExecContext(ctx,
		`INSERT INTO user (id, name, note, config) VALUES (1, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET name=excluded.name, note=excluded.note, config=excluded.config`,
		u.Name, note, config,
	); err != nil {
		return fmt.Errorf("storage: update user: %w", err)
	}
	return nil
}
