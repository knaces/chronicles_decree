// Promptbook repo (promptbook table in profile.db). The promptbook
// package owns semantics; this is SQL only.
//
// Entries are referenced by NAME from the user profile config and
// chat-scoped refs. Notes are meta text and never prompt text; Text is
// the supplement.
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
	Placement string
	Scope     string
	CreatedBy string
	Version   string
	Position  float64
	CreatedAt int64
	UpdatedAt int64
}

// promptbookColumns is the shared SELECT list (order matters for scan).
const promptbookColumns = `id, name, note, text, placement, scope, created_by, version, position, created_at, updated_at`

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
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Note, &rec.Text,
			&rec.Placement, &rec.Scope, &rec.CreatedBy, &rec.Version, &rec.Position, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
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
	).Scan(&rec.ID, &rec.Name, &rec.Note, &rec.Text,
		&rec.Placement, &rec.Scope, &rec.CreatedBy, &rec.Version, &rec.Position, &rec.CreatedAt, &rec.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return PromptbookRecord{}, fmt.Errorf("storage: promptbook %q: %w", name, ErrNotFound)
	}
	if err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: get promptbook %q: %w", name, err)
	}
	return rec, nil
}

// UpsertPromptbook inserts or updates by name. New entries get the next
// position slot (MAX + 1000); CreatedAt is preserved across updates. expected
// is the integer updated_at revision the caller last read (0 = unconditional);
// the compare and the write share one transaction.
//
// Promptbook has no RFC3339 token column and none may be added, so the stored
// integer updated_at doubles as the revision token: it is max(unix_now,
// previous+1), which means a rapid burst of writes yields second values that
// run ahead of the wall clock. The column is a revision, not a timestamp.
func (m *Manager) UpsertPromptbook(ctx context.Context, rec PromptbookRecord, expected int64) (PromptbookRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	if rec.Placement == "" {
		rec.Placement = "instruction"
	}
	if rec.Scope == "" {
		rec.Scope = `["user","party","universe"]`
	}

	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: upsert promptbook: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var stored int64
	err = tx.QueryRowContext(ctx,
		`SELECT updated_at FROM promptbook WHERE name = ?`, rec.Name).Scan(&stored)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if expected != 0 {
			return PromptbookRecord{}, ErrConflict
		}
	case err != nil:
		return PromptbookRecord{}, fmt.Errorf("storage: read promptbook %q revision: %w", rec.Name, err)
	default:
		if err := compareRevision(stored, expected); err != nil {
			return PromptbookRecord{}, err
		}
		if stored >= rec.UpdatedAt {
			rec.UpdatedAt = stored + 1
		}
	}

	if _, err := tx.ExecContext(ctx,
		`INSERT INTO promptbook (name, note, text, placement, scope, created_by, version, position, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1000 FROM promptbook), ?, ?)
		 ON CONFLICT (name) DO UPDATE SET
		     note = excluded.note,
		     text = excluded.text,
		     placement = excluded.placement,
		     scope = excluded.scope,
		     created_by = excluded.created_by,
		     version = excluded.version,
		     updated_at = excluded.updated_at`,
		rec.Name, rec.Note, rec.Text, rec.Placement, rec.Scope, rec.CreatedBy, rec.Version, rec.CreatedAt, rec.UpdatedAt,
	); err != nil {
		return PromptbookRecord{}, fmt.Errorf("storage: upsert promptbook %q: %w", rec.Name, err)
	}

	var out PromptbookRecord
	if err := tx.QueryRowContext(ctx,
		`SELECT `+promptbookColumns+` FROM promptbook WHERE name = ?`, rec.Name,
	).Scan(&out.ID, &out.Name, &out.Note, &out.Text,
		&out.Placement, &out.Scope, &out.CreatedBy, &out.Version, &out.Position, &out.CreatedAt, &out.UpdatedAt); err != nil {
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

// RenamePromptbook changes one entry's name key (used by the legacy-name
// migration). The caller owns uniqueness; a duplicate name returns the SQL
// constraint error.
func (m *Manager) RenamePromptbook(ctx context.Context, oldName, newName string) error {
	res, err := m.core.ExecContext(ctx,
		`UPDATE promptbook SET name = ?, updated_at = ? WHERE name = ?`,
		newName, time.Now().Unix(), oldName)
	if err != nil {
		return fmt.Errorf("storage: rename promptbook %q -> %q: %w", oldName, newName, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: promptbook %q: %w", oldName, ErrNotFound)
	}
	return nil
}
