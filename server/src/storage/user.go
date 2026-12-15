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
	// UpdatedAt is the RFC3339Nano write token; empty means the row has no
	// token yet, so its first save writes unconditionally.
	UpdatedAt string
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
	var note, config, updatedAt sql.NullString
	err := q.QueryRowContext(ctx,
		`SELECT id, name, note, config, updated_at FROM user WHERE id = 1`,
	).Scan(&u.ID, &u.Name, &note, &config, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return UserRecord{ID: 1}, nil
	}
	if err != nil {
		return UserRecord{}, fmt.Errorf("storage: get user: %w", err)
	}
	u.Note = note.String
	u.Config = config.String
	u.UpdatedAt = updatedAt.String
	return u, nil
}

// updateUserRow upserts the profile row and stamps the write token on the
// record it is given, so the caller can return the written token.
func updateUserRow(ctx context.Context, e userRowExecer, u *UserRecord) error {
	var note, config any
	if u.Note != "" {
		note = u.Note
	}
	if u.Config != "" {
		config = u.Config
	}
	u.UpdatedAt = writeToken()
	if _, err := e.ExecContext(ctx,
		`INSERT INTO user (id, name, note, config, updated_at) VALUES (1, ?, ?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET name=excluded.name, note=excluded.note,
		     config=excluded.config, updated_at=excluded.updated_at`,
		u.Name, note, config, u.UpdatedAt,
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

// UpdateUser upserts the profile row (always id = 1). expected is the stored
// write token the caller last read: a non-empty value must still match or the
// write is rejected with ErrConflict. The compare and the write share one
// BEGIN IMMEDIATE transaction.
func (m *Manager) UpdateUser(ctx context.Context, u UserRecord, expected string) error {
	_, err := m.UpdateUserTx(ctx, expected, func(UserRecord) (UserRecord, error) {
		return u, nil
	})
	return err
}

// UpdateUserTx performs one atomic read-modify-write of the profile row. fn
// receives the stored record (an empty id=1 record when the row is absent) and
// returns the record to write; the compare, the read, the callback, and the
// write share one BEGIN IMMEDIATE transaction, so concurrent writers cannot
// interleave and drop each other's config domains. expected is the token the
// caller last read; empty means an unconditional write.
func (m *Manager) UpdateUserTx(ctx context.Context, expected string, fn func(UserRecord) (UserRecord, error)) (UserRecord, error) {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return UserRecord{}, fmt.Errorf("storage: update user begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	current, err := getUserRow(ctx, tx)
	if err != nil {
		return UserRecord{}, err
	}
	if err := CompareToken(current.UpdatedAt, expected); err != nil {
		return UserRecord{}, err
	}
	next, err := fn(current)
	if err != nil {
		return UserRecord{}, err
	}
	next.ID = 1
	if err := updateUserRow(ctx, tx, &next); err != nil {
		return UserRecord{}, err
	}
	if err := tx.Commit(); err != nil {
		return UserRecord{}, err
	}
	return next, nil
}
