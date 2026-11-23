// User profile repo (user table in profile.db). Single-row local profile;
// the user package owns semantics, this is SQL only.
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

// userRowQuerier and userRowExecer are the single-row read/write surface
// shared by the plain and transactional paths.
type userRowQuerier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

type userRowExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

func getUserRow(ctx context.Context, q userRowQuerier) (UserRecord, error) {
	var u UserRecord
	var note, config sql.NullString
	err := q.QueryRowContext(ctx,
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

func updateUserRow(ctx context.Context, e userRowExecer, u UserRecord) error {
	var note, config any
	if u.Note != "" {
		note = u.Note
	}
	if u.Config != "" {
		config = u.Config
	}
	if _, err := e.ExecContext(ctx,
		`INSERT INTO user (id, name, note, config) VALUES (1, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET name=excluded.name, note=excluded.note, config=excluded.config`,
		u.Name, note, config,
	); err != nil {
		return fmt.Errorf("storage: update user: %w", err)
	}
	return nil
}

// GetUser returns the profile. A missing profile returns an empty
// record with no error (first boot before any UpdateUser).
func (m *Manager) GetUser(ctx context.Context) (UserRecord, error) {
	return getUserRow(ctx, m.core)
}

// UpdateUser upserts the profile row (always id = 1).
func (m *Manager) UpdateUser(ctx context.Context, u UserRecord) error {
	return updateUserRow(ctx, m.core, u)
}

// UpdateUserTx performs one atomic read-modify-write of the profile row. fn
// receives the stored record (an empty id=1 record when the row is absent) and
// returns the record to write; the read, the callback, and the write share one
// BEGIN IMMEDIATE transaction, so concurrent writers cannot interleave and
// drop each other's config domains.
func (m *Manager) UpdateUserTx(ctx context.Context, fn func(UserRecord) (UserRecord, error)) (UserRecord, error) {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return UserRecord{}, fmt.Errorf("storage: update user begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	current, err := getUserRow(ctx, tx)
	if err != nil {
		return UserRecord{}, err
	}
	next, err := fn(current)
	if err != nil {
		return UserRecord{}, err
	}
	next.ID = 1
	if err := updateUserRow(ctx, tx, next); err != nil {
		return UserRecord{}, err
	}
	if err := tx.Commit(); err != nil {
		return UserRecord{}, err
	}
	return next, nil
}
