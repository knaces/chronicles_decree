// Promptbook repo (promptbook table in App_Core.db). The promptbook
// package owns semantics; this is SQL only.
//
// Entries are referenced by NAME from universe cards and the user
// profile. Notes are meta text and never prompt text; Text is the
// supplement (prompt text); Owner is empty for shared/public entries.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// PromptbookRecord is one promptbook entry row.
type PromptbookRecord struct {
	ID        int64
	Name      string
	Note      string
	Text      string
	Owner     string
	Position  float64
	CreatedAt int64
	UpdatedAt int64
}

// promptbookColumns is the shared SELECT list (order matters for scan).
const promptbookColumns = `id, name, note, text, owner, position, created_at, updated_at`

// ListPromptbook returns entries in display order (position, then id).
func (m *Manager) ListPromptbook(ctx context.Context) ([]PromptbookRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT `+promptbookColumns+` FROM promptbook ORDER BY position, id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list promptbook: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []PromptbookRecord
	for rows.Next() {
		var rec PromptbookRecord
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Note, &rec.Text, &rec.Owner,
			&rec.Position, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
			return nil, fmt.Errorf("storage: scan promptbook: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list promptbook: %w", err)
	}
	return out, nil
}

// GetPromptbook returns one entry by name; missing -> ErrNotFound.
func (m *Manager) GetPromptbook(ctx context.Context, name string) (PromptbookRecord, error) {
	var rec PromptbookRecord
	err := m.core.QueryRowContext(ctx,
		`SELECT `+promptbookColumns+` FROM promptbook WHERE name = ?`, name,
	).Scan(&rec.ID, &rec.Name, &rec.Note, &rec.Text, &rec.Owner,
		&rec.Position, &rec.CreatedAt, &rec.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return PromptbookRecord{}, fmt.Errorf("storage: promptbook %q: %w", name, ErrNotFound)
	}
	if err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: get promptbook %q: %w", name, err)
	}
	return rec, nil
}

// UpsertPromptbook inserts or updates by name. New entries get the next
// position slot (MAX + 1000); CreatedAt is preserved across updates.
func (m *Manager) UpsertPromptbook(ctx context.Context, rec PromptbookRecord) (PromptbookRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now

	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: upsert promptbook: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO promptbook (name, note, text, owner, position, created_at, updated_at)
		 VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000 FROM promptbook), ?, ?)
		 ON CONFLICT (name) DO UPDATE SET
		     note = excluded.note,
		     text = excluded.text,
		     owner = excluded.owner,
		     updated_at = excluded.updated_at`,
		rec.Name, rec.Note, rec.Text, rec.Owner, rec.CreatedAt, rec.UpdatedAt,
	); err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: upsert promptbook %q: %w", rec.Name, err)
	}

	var out PromptbookRecord
	if err := tx.QueryRowContext(ctx,
		`SELECT `+promptbookColumns+` FROM promptbook WHERE name = ?`, rec.Name,
	).Scan(&out.ID, &out.Name, &out.Note, &out.Text, &out.Owner,
		&out.Position, &out.CreatedAt, &out.UpdatedAt); err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: read back promptbook %q: %w", rec.Name, err)
	}
	if err := tx.Commit(); err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: upsert promptbook %q: %w", rec.Name, err)
	}
	return out, nil
}

// DeletePromptbook removes one entry by name; missing -> ErrNotFound.
func (m *Manager) DeletePromptbook(ctx context.Context, name string) error {
	res, err := m.core.ExecContext(ctx, `DELETE FROM promptbook WHERE name = ?`, name)
	if err != nil {
		return fmt.Errorf("storage: delete promptbook %q: %w", name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: promptbook %q: %w", name, ErrNotFound)
	}
	return nil
}
