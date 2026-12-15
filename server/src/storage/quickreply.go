// Quick reply repo (quick_reply table in profile.db). The quickreplies
// package owns semantics; this is SQL only.
//
// Entries are referenced by NAME from the API/UI; Shortcut is an optional
// slash token ("/hi") the composer expands before sending.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// QuickReplyRecord is one profile-scoped quick reply row.
type QuickReplyRecord struct {
	ID        int64
	Name      string
	Text      string
	Shortcut  string
	Category  string
	Position  float64
	CreatedAt int64
	UpdatedAt int64
	// UpdatedAtToken is the RFC3339Nano write token; UpdatedAt stays unix
	// seconds for display. Empty token means the row has not been written
	// since the token column landed.
	UpdatedAtToken string
}

// quickReplyColumns is the shared SELECT list (order matters for scan).
const quickReplyColumns = `id, name, text, shortcut, category, position, created_at, updated_at, updated_at_token`

// ListQuickReplies returns entries in display order (position, then id).
func (m *Manager) ListQuickReplies(ctx context.Context) ([]QuickReplyRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT `+quickReplyColumns+` FROM quick_reply ORDER BY position, id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list quick replies: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []QuickReplyRecord
	for rows.Next() {
		var rec QuickReplyRecord
		var token sql.NullString
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Text, &rec.Shortcut, &rec.Category,
			&rec.Position, &rec.CreatedAt, &rec.UpdatedAt, &token); err != nil {
			return nil, fmt.Errorf("storage: scan quick reply: %w", err)
		}
		rec.UpdatedAtToken = token.String
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list quick replies: %w", err)
	}
	return out, nil
}

// GetQuickReply returns one entry by name; missing -> ErrNotFound.
func (m *Manager) GetQuickReply(ctx context.Context, name string) (QuickReplyRecord, error) {
	var rec QuickReplyRecord
	var token sql.NullString
	err := m.core.QueryRowContext(ctx,
		`SELECT `+quickReplyColumns+` FROM quick_reply WHERE name = ?`, name,
	).Scan(&rec.ID, &rec.Name, &rec.Text, &rec.Shortcut, &rec.Category,
		&rec.Position, &rec.CreatedAt, &rec.UpdatedAt, &token)
	if errors.Is(err, sql.ErrNoRows) {
		return QuickReplyRecord{}, fmt.Errorf("storage: quick reply %q: %w", name, ErrNotFound)
	}
	if err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: get quick reply %q: %w", name, err)
	}
	rec.UpdatedAtToken = token.String
	return rec, nil
}

// UpsertQuickReply inserts or updates by name. New entries get the next
// position slot (MAX + 1000); CreatedAt is preserved across updates. expected
// is the stored updated_at_token the caller last read: a non-empty value must
// still match (empty = unconditional). The compare, the upsert, and the token
// stamp share one BEGIN IMMEDIATE transaction, so a stale write cannot land
// between the check and the write.
func (m *Manager) UpsertQuickReply(ctx context.Context, rec QuickReplyRecord, expected string) (QuickReplyRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now

	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: upsert quick reply: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var stored sql.NullString
	err = tx.QueryRowContext(ctx,
		`SELECT updated_at_token FROM quick_reply WHERE name = ?`, rec.Name).Scan(&stored)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if expected != "" {
			return QuickReplyRecord{}, ErrConflict
		}
	case err != nil:
		return QuickReplyRecord{}, fmt.Errorf("storage: read quick reply %q token: %w", rec.Name, err)
	default:
		if err := CompareToken(stored.String, expected); err != nil {
			return QuickReplyRecord{}, err
		}
	}
	rec.UpdatedAtToken = writeToken()

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO quick_reply (name, text, shortcut, category, position, created_at, updated_at, updated_at_token)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000 FROM quick_reply), ?, ?, ?)
		 ON CONFLICT (name) DO UPDATE SET
		     text = excluded.text,
		     shortcut = excluded.shortcut,
		     category = excluded.category,
		     updated_at = excluded.updated_at,
		     updated_at_token = excluded.updated_at_token`,
		rec.Name, rec.Text, rec.Shortcut, rec.Category, rec.CreatedAt, rec.UpdatedAt, rec.UpdatedAtToken,
	); err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: upsert quick reply %q: %w", rec.Name, err)
	}

	var out QuickReplyRecord
	var token sql.NullString
	if err := tx.QueryRowContext(ctx,
		`SELECT `+quickReplyColumns+` FROM quick_reply WHERE name = ?`, rec.Name,
	).Scan(&out.ID, &out.Name, &out.Text, &out.Shortcut, &out.Category,
		&out.Position, &out.CreatedAt, &out.UpdatedAt, &token); err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: read back quick reply %q: %w", rec.Name, err)
	}
	out.UpdatedAtToken = token.String
	if err := tx.Commit(); err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: upsert quick reply %q: %w", rec.Name, err)
	}
	return out, nil
}

// DeleteQuickReply removes one entry by name; missing -> ErrNotFound.
func (m *Manager) DeleteQuickReply(ctx context.Context, name string) error {
	res, err := m.core.ExecContext(ctx, `DELETE FROM quick_reply WHERE name = ?`, name)
	if err != nil {
		return fmt.Errorf("storage: delete quick reply %q: %w", name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: quick reply %q: %w", name, ErrNotFound)
	}
	return nil
}

// SetQuickReplyPositions rewrites display order in one transaction: the
// first name becomes 1000, the next 2000, and so on. Missing names ->
// ErrNotFound (and the transaction rolls back).
func (m *Manager) SetQuickReplyPositions(ctx context.Context, names []string) error {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return fmt.Errorf("storage: reorder quick replies: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for i, name := range names {
		res, err := tx.ExecContext(ctx,
			`UPDATE quick_reply SET position = ? WHERE name = ?`, float64((i+1)*1000), name)
		if err != nil {
			return fmt.Errorf("storage: reorder quick reply %q: %w", name, err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return fmt.Errorf("storage: quick reply %q: %w", name, ErrNotFound)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: reorder quick replies: %w", err)
	}
	return nil
}
