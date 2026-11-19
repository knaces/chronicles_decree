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
}

// quickReplyColumns is the shared SELECT list (order matters for scan).
const quickReplyColumns = `id, name, text, shortcut, category, position, created_at, updated_at`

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
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Text, &rec.Shortcut, &rec.Category,
			&rec.Position, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
			return nil, fmt.Errorf("storage: scan quick reply: %w", err)
		}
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
	err := m.core.QueryRowContext(ctx,
		`SELECT `+quickReplyColumns+` FROM quick_reply WHERE name = ?`, name,
	).Scan(&rec.ID, &rec.Name, &rec.Text, &rec.Shortcut, &rec.Category,
		&rec.Position, &rec.CreatedAt, &rec.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return QuickReplyRecord{}, fmt.Errorf("storage: quick reply %q: %w", name, ErrNotFound)
	}
	if err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: get quick reply %q: %w", name, err)
	}
	return rec, nil
}

// UpsertQuickReply inserts or updates by name. New entries get the next
// position slot (MAX + 1000); CreatedAt is preserved across updates.
func (m *Manager) UpsertQuickReply(ctx context.Context, rec QuickReplyRecord) (QuickReplyRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now

	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: upsert quick reply: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO quick_reply (name, text, shortcut, category, position, created_at, updated_at)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000 FROM quick_reply), ?, ?)
		 ON CONFLICT (name) DO UPDATE SET
		     text = excluded.text,
		     shortcut = excluded.shortcut,
		     category = excluded.category,
		     updated_at = excluded.updated_at`,
		rec.Name, rec.Text, rec.Shortcut, rec.Category, rec.CreatedAt, rec.UpdatedAt,
	); err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: upsert quick reply %q: %w", rec.Name, err)
	}

	var out QuickReplyRecord
	if err := tx.QueryRowContext(ctx,
		`SELECT `+quickReplyColumns+` FROM quick_reply WHERE name = ?`, rec.Name,
	).Scan(&out.ID, &out.Name, &out.Text, &out.Shortcut, &out.Category,
		&out.Position, &out.CreatedAt, &out.UpdatedAt); err != nil {
		return QuickReplyRecord{}, fmt.Errorf("storage: read back quick reply %q: %w", rec.Name, err)
	}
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
	tx, err := m.core.BeginTx(ctx, nil)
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
