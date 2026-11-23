// Profile lorebook repos (user libraries). Universe lorebooks live in
// the universe card; chat lorebooks live in the per-chat DB. The
// lorebookmgr package owns semantics.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// LorebookRecord is one user lorebook entry row in App_Core.db.
type LorebookRecord struct {
	ID        int64
	Scope     string // user
	Book      string // user lorebook name
	Name      string
	Config    string // JSON lorebooks.Spec
	Enabled   bool
	CreatedAt int64
	UpdatedAt int64
}

// LorebookBookRecord is one named user lorebook (may be empty).
type LorebookBookRecord struct {
	ID        int64
	Scope     string
	Name      string
	Note      string
	CreatedBy string
	Version   string
	Count     int
	CreatedAt int64
	UpdatedAt int64
}

// ListLorebookBooks returns named books for one scope with entry counts.
func (m *Manager) ListLorebookBooks(ctx context.Context, scope string) ([]LorebookBookRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT b.id, b.scope, b.name, b.note, b.created_by, b.version, b.created_at, b.updated_at,
			(SELECT COUNT(*) FROM lorebook l WHERE l.scope = b.scope AND l.book = b.name)
		 FROM lorebook_book b
		 WHERE b.scope = ?
		 ORDER BY b.name`, scope)
	if err != nil {
		return nil, fmt.Errorf("storage: list lorebook books: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []LorebookBookRecord{}
	for rows.Next() {
		var rec LorebookBookRecord
		if err := rows.Scan(&rec.ID, &rec.Scope, &rec.Name, &rec.Note, &rec.CreatedBy, &rec.Version,
			&rec.CreatedAt, &rec.UpdatedAt, &rec.Count); err != nil {
			return nil, fmt.Errorf("storage: scan lorebook book: %w", err)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// GetLorebookBook returns one named book by scope+name.
func (m *Manager) GetLorebookBook(ctx context.Context, scope, name string) (LorebookBookRecord, error) {
	var rec LorebookBookRecord
	err := m.core.QueryRowContext(ctx,
		`SELECT b.id, b.scope, b.name, b.note, b.created_by, b.version, b.created_at, b.updated_at,
			(SELECT COUNT(*) FROM lorebook l WHERE l.scope = b.scope AND l.book = b.name)
		 FROM lorebook_book b WHERE b.scope = ? AND b.name = ?`, scope, name).
		Scan(&rec.ID, &rec.Scope, &rec.Name, &rec.Note, &rec.CreatedBy, &rec.Version,
			&rec.CreatedAt, &rec.UpdatedAt, &rec.Count)
	if errors.Is(err, sql.ErrNoRows) {
		return LorebookBookRecord{}, fmt.Errorf("storage: lorebook book %s/%s: %w", scope, name, ErrNotFound)
	}
	if err != nil {
		return LorebookBookRecord{}, fmt.Errorf("storage: get lorebook book %s/%s: %w", scope, name, err)
	}
	return rec, nil
}

// PutLorebookBook upserts named book metadata.
func (m *Manager) PutLorebookBook(ctx context.Context, rec LorebookBookRecord) (LorebookBookRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	if _, err := m.core.ExecContext(ctx,
		`INSERT INTO lorebook_book (scope, name, note, created_by, version, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (scope, name) DO UPDATE SET note=excluded.note,
			created_by=excluded.created_by, version=excluded.version, updated_at=excluded.updated_at`,
		rec.Scope, rec.Name, rec.Note, rec.CreatedBy, rec.Version, rec.CreatedAt, rec.UpdatedAt,
	); err != nil {
		return LorebookBookRecord{}, fmt.Errorf("storage: put lorebook book %s/%s: %w", rec.Scope, rec.Name, err)
	}
	return m.GetLorebookBook(ctx, rec.Scope, rec.Name)
}

// RenameLorebookBook moves one user book and all its entries to a new name in
// one transaction. It is the identity migration/rename seam. Chat
// `lorebook.refs` live in per-chat DBs, so the caller must also migrate them
// (lorebookmgr.renameChatRefs); this repo cannot see those databases.
func (m *Manager) RenameLorebookBook(ctx context.Context, scope, oldName, newName string) error {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return fmt.Errorf("storage: rename lorebook book: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx,
		`UPDATE lorebook_book SET name = ?, updated_at = ? WHERE scope = ? AND name = ?`,
		newName, time.Now().Unix(), scope, oldName)
	if err != nil {
		return fmt.Errorf("storage: rename lorebook book %s/%s: %w", scope, oldName, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("storage: lorebook book %s/%s: %w", scope, oldName, ErrNotFound)
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE lorebook SET book = ? WHERE scope = ? AND book = ?`,
		newName, scope, oldName); err != nil {
		return fmt.Errorf("storage: rename lorebook entries %s/%s: %w", scope, oldName, err)
	}
	return tx.Commit()
}

// DeleteLorebookBook removes one named book and its entries.
func (m *Manager) DeleteLorebookBook(ctx context.Context, scope, name string) error {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return fmt.Errorf("storage: delete lorebook book: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM lorebook WHERE scope = ? AND book = ?`, scope, name); err != nil {
		return fmt.Errorf("storage: delete lorebook entries %s/%s: %w", scope, name, err)
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM lorebook_book WHERE scope = ? AND name = ?`, scope, name)
	if err != nil {
		return fmt.Errorf("storage: delete lorebook book %s/%s: %w", scope, name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: lorebook book %s/%s: %w", scope, name, ErrNotFound)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: commit lorebook book delete: %w", err)
	}
	return nil
}

// ListCoreLorebooks returns rows for one scope/book (empty book = all).
func (m *Manager) ListCoreLorebooks(ctx context.Context, scope, book string) ([]LorebookRecord, error) {
	query := `SELECT id, scope, book, name, config, enabled, created_at, updated_at FROM lorebook`
	args := []any{}
	where := []string{}
	if scope != "" {
		where = append(where, "scope = ?")
		args = append(args, scope)
	}
	if book != "" {
		where = append(where, "book = ?")
		args = append(args, book)
	}
	if len(where) > 0 {
		query += " WHERE " + where[0]
		for _, clause := range where[1:] {
			query += " AND " + clause
		}
	}
	query += ` ORDER BY scope, book, name`
	rows, err := m.core.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("storage: list core lorebooks: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []LorebookRecord{}
	for rows.Next() {
		rec, err := scanCoreLorebook(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan core lorebook: %w", err)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// GetCoreLorebook returns one row by (scope, book, name).
func (m *Manager) GetCoreLorebook(ctx context.Context, scope, book, name string) (LorebookRecord, error) {
	rec, err := scanCoreLorebook(m.core.QueryRowContext(ctx,
		`SELECT id, scope, book, name, config, enabled, created_at, updated_at
		 FROM lorebook WHERE scope = ? AND book = ? AND name = ?`, scope, book, name))
	return coreLorebookResult(rec, err, scope, book, name)
}

// PutCoreLorebook upserts one row by (scope, book, name).
func (m *Manager) PutCoreLorebook(ctx context.Context, rec LorebookRecord) (LorebookRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	if _, err := m.core.ExecContext(ctx,
		`INSERT INTO lorebook (scope, book, name, config, enabled, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT (scope, book, name) DO UPDATE SET
			config=excluded.config, enabled=excluded.enabled, updated_at=excluded.updated_at`,
		rec.Scope, rec.Book, rec.Name, rec.Config, boolInt(rec.Enabled), rec.CreatedAt, rec.UpdatedAt,
	); err != nil {
		return LorebookRecord{}, fmt.Errorf("storage: put core lorebook %s/%s/%s: %w", rec.Scope, rec.Book, rec.Name, err)
	}
	return m.GetCoreLorebook(ctx, rec.Scope, rec.Book, rec.Name)
}

// DeleteCoreLorebook removes one row by (scope, book, name).
func (m *Manager) DeleteCoreLorebook(ctx context.Context, scope, book, name string) error {
	res, err := m.core.ExecContext(ctx,
		`DELETE FROM lorebook WHERE scope = ? AND book = ? AND name = ?`, scope, book, name)
	if err != nil {
		return fmt.Errorf("storage: delete core lorebook %s/%s/%s: %w", scope, book, name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: lorebook %s/%s/%s: %w", scope, book, name, ErrNotFound)
	}
	return nil
}

// ReplaceCoreLorebooks replaces every row in one scope/book.
func (m *Manager) ReplaceCoreLorebooks(ctx context.Context, scope, book string, rows []LorebookRecord) error {
	tx, err := beginWrite(ctx, m.core)
	if err != nil {
		return fmt.Errorf("storage: replace core lorebooks: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM lorebook WHERE scope = ? AND book = ?`, scope, book); err != nil {
		return fmt.Errorf("storage: clear core lorebooks %s/%s: %w", scope, book, err)
	}
	now := time.Now().Unix()
	for _, rec := range rows {
		if rec.CreatedAt == 0 {
			rec.CreatedAt = now
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO lorebook (scope, book, name, config, enabled, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
			scope, book, rec.Name, rec.Config, boolInt(rec.Enabled), rec.CreatedAt, now,
		); err != nil {
			return fmt.Errorf("storage: replace core lorebook %s/%s/%s: %w", scope, book, rec.Name, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: commit core lorebooks: %w", err)
	}
	return nil
}

func scanCoreLorebook(sc interface{ Scan(dest ...any) error }) (LorebookRecord, error) {
	var rec LorebookRecord
	var enabled int
	if err := sc.Scan(&rec.ID, &rec.Scope, &rec.Book, &rec.Name, &rec.Config, &enabled,
		&rec.CreatedAt, &rec.UpdatedAt); err != nil {
		return LorebookRecord{}, err
	}
	rec.Enabled = enabled != 0
	return rec, nil
}

func coreLorebookResult(rec LorebookRecord, err error, scope, book, name string) (LorebookRecord, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return LorebookRecord{}, fmt.Errorf("storage: lorebook %s/%s/%s: %w", scope, book, name, ErrNotFound)
	}
	if err != nil {
		return LorebookRecord{}, fmt.Errorf("storage: get lorebook %s/%s/%s: %w", scope, book, name, err)
	}
	return rec, nil
}
