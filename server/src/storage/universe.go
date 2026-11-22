// Universe repo (universe and universe_character tables in profile.db).
// The universe package owns card semantics; this is SQL only.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// UniverseRecord is one universe card row. Config is the card JSON without
// characters (images still live in the config).
type UniverseRecord struct {
	ID            int64
	Name          string
	Config        string
	Source        string // '' user | template
	SourceKey     string // shipped template folder
	OriginVersion string
	EditedAt      int64
	CreatedAt     int64
	UpdatedAt     int64
}

// UniverseCharacterRecord is one universe-local character card row.
type UniverseCharacterRecord struct {
	UniverseID int64
	Key        string
	Config     string
	CreatedAt  int64
	UpdatedAt  int64
}

const universeColumns = `id, name, config, source, source_key, origin_version,
	edited_at, created_at, updated_at`

// ListUniverses returns every card ordered by name.
func (m *Manager) ListUniverses(ctx context.Context) ([]UniverseRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT `+universeColumns+` FROM universe ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("storage: list universes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []UniverseRecord
	for rows.Next() {
		rec, err := scanUniverse(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan universe: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list universes: %w", err)
	}
	return out, nil
}

// GetUniverse returns one card by unique name; missing -> ErrNotFound.
func (m *Manager) GetUniverse(ctx context.Context, name string) (UniverseRecord, error) {
	rec, err := scanUniverse(m.core.QueryRowContext(ctx,
		`SELECT `+universeColumns+` FROM universe WHERE name = ?`, name))
	return universeResult(rec, err, fmt.Sprintf("universe %q", name))
}

// GetUniverseBySource returns an imported card by (source, source_key);
// missing -> ErrNotFound.
func (m *Manager) GetUniverseBySource(ctx context.Context, source, key string) (UniverseRecord, error) {
	rec, err := scanUniverse(m.core.QueryRowContext(ctx,
		`SELECT `+universeColumns+` FROM universe WHERE source = ? AND source_key = ?`,
		source, key))
	return universeResult(rec, err, fmt.Sprintf("universe %s/%s", source, key))
}

// SaveUniverse inserts or updates one card by name (created_at preserved) in
// one immediate transaction.
func (m *Manager) SaveUniverse(ctx context.Context, rec UniverseRecord) (UniverseRecord, error) {
	now := time.Now().Unix()
	tx, err := m.core.BeginTx(ctx, nil) // _txlock=immediate
	if err != nil {
		return UniverseRecord{}, fmt.Errorf("storage: save universe begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var id, createdAt int64
	err = tx.QueryRowContext(ctx,
		`SELECT id, created_at FROM universe WHERE name = ?`, rec.Name).Scan(&id, &createdAt)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		if rec.CreatedAt == 0 {
			rec.CreatedAt = now
		}
		rec.UpdatedAt = now
		res, err := tx.ExecContext(ctx,
			`INSERT INTO universe (name, config, source, source_key, origin_version,
				edited_at, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			rec.Name, rec.Config, rec.Source, rec.SourceKey, rec.OriginVersion,
			rec.EditedAt, rec.CreatedAt, rec.UpdatedAt)
		if err != nil {
			return UniverseRecord{}, fmt.Errorf("storage: create universe %q: %w", rec.Name, err)
		}
		rec.ID, err = res.LastInsertId()
		if err != nil {
			return UniverseRecord{}, fmt.Errorf("storage: universe id: %w", err)
		}
	case err != nil:
		return UniverseRecord{}, fmt.Errorf("storage: read universe %q: %w", rec.Name, err)
	default:
		rec.ID = id
		rec.CreatedAt = createdAt
		rec.UpdatedAt = now
		if _, err := tx.ExecContext(ctx,
			`UPDATE universe SET config=?, source=?, source_key=?, origin_version=?,
				edited_at=?, updated_at=? WHERE id = ?`,
			rec.Config, rec.Source, rec.SourceKey, rec.OriginVersion,
			rec.EditedAt, rec.UpdatedAt, rec.ID); err != nil {
			return UniverseRecord{}, fmt.Errorf("storage: update universe %q: %w", rec.Name, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return UniverseRecord{}, fmt.Errorf("storage: save universe commit: %w", err)
	}
	return rec, nil
}

// RenameUniverse changes a card's name and config in one statement.
func (m *Manager) RenameUniverse(ctx context.Context, oldName, newName, config string) error {
	res, err := m.core.ExecContext(ctx,
		`UPDATE universe SET name=?, config=?, updated_at=? WHERE name=?`,
		newName, config, time.Now().Unix(), oldName)
	if err != nil {
		return fmt.Errorf("storage: rename universe %q: %w", oldName, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: universe %q: %w", oldName, ErrNotFound)
	}
	return nil
}

// DeleteUniverse removes one card and its character rows.
func (m *Manager) DeleteUniverse(ctx context.Context, name string) error {
	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: delete universe begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	var id int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM universe WHERE name = ?`, name).Scan(&id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("storage: universe %q: %w", name, ErrNotFound)
		}
		return fmt.Errorf("storage: delete universe %q: %w", name, err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM universe_character WHERE universe_id = ?`, id); err != nil {
		return fmt.Errorf("storage: delete universe characters: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM universe WHERE id = ?`, id); err != nil {
		return fmt.Errorf("storage: delete universe %q: %w", name, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: delete universe commit: %w", err)
	}
	return nil
}

// ListUniverseCharacters returns one universe's cards ordered by key.
func (m *Manager) ListUniverseCharacters(ctx context.Context, universeID int64) ([]UniverseCharacterRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT universe_id, key, config, created_at, updated_at
		 FROM universe_character WHERE universe_id = ? ORDER BY key`, universeID)
	if err != nil {
		return nil, fmt.Errorf("storage: list universe characters: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []UniverseCharacterRecord
	for rows.Next() {
		var rec UniverseCharacterRecord
		if err := rows.Scan(&rec.UniverseID, &rec.Key, &rec.Config, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
			return nil, fmt.Errorf("storage: scan universe character: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list universe characters: %w", err)
	}
	return out, nil
}

// PutUniverseCharacter upserts one card by (universe_id, key).
func (m *Manager) PutUniverseCharacter(ctx context.Context, universeID int64, key, config string) error {
	now := time.Now().Unix()
	_, err := m.core.ExecContext(ctx,
		`INSERT INTO universe_character (universe_id, key, config, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(universe_id, key) DO UPDATE SET config=excluded.config, updated_at=excluded.updated_at`,
		universeID, key, config, now, now)
	if err != nil {
		return fmt.Errorf("storage: save universe character %q: %w", key, err)
	}
	return nil
}

// DeleteUniverseCharacter removes one card by (universe_id, key).
func (m *Manager) DeleteUniverseCharacter(ctx context.Context, universeID int64, key string) error {
	res, err := m.core.ExecContext(ctx,
		`DELETE FROM universe_character WHERE universe_id = ? AND key = ?`, universeID, key)
	if err != nil {
		return fmt.Errorf("storage: delete universe character %q: %w", key, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: universe character %q: %w", key, ErrNotFound)
	}
	return nil
}

// DeleteUniverseCharacters clears every local card for one universe.
func (m *Manager) DeleteUniverseCharacters(ctx context.Context, universeID int64) error {
	_, err := m.core.ExecContext(ctx,
		`DELETE FROM universe_character WHERE universe_id = ?`, universeID)
	if err != nil {
		return fmt.Errorf("storage: clear universe characters: %w", err)
	}
	return nil
}

// ReplaceUniverseCharacters swaps one universe's character cards in one
// transaction (used by imports that replace the whole card set).
func (m *Manager) ReplaceUniverseCharacters(ctx context.Context, universeID int64, cards []UniverseCharacterRecord) error {
	now := time.Now().Unix()
	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: replace universe characters begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM universe_character WHERE universe_id = ?`, universeID); err != nil {
		return fmt.Errorf("storage: clear universe characters: %w", err)
	}
	for _, card := range cards {
		created := card.CreatedAt
		if created == 0 {
			created = now
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO universe_character (universe_id, key, config, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(universe_id, key) DO UPDATE SET config=excluded.config, updated_at=excluded.updated_at`,
			universeID, card.Key, card.Config, created, now); err != nil {
			return fmt.Errorf("storage: save universe character %q: %w", card.Key, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: replace universe characters commit: %w", err)
	}
	return nil
}

func universeResult(rec UniverseRecord, err error, label string) (UniverseRecord, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return UniverseRecord{}, fmt.Errorf("storage: %s: %w", label, ErrNotFound)
	}
	if err != nil {
		return UniverseRecord{}, fmt.Errorf("storage: get %s: %w", label, err)
	}
	return rec, nil
}

func scanUniverse(sc interface{ Scan(dest ...any) error }) (UniverseRecord, error) {
	var rec UniverseRecord
	if err := sc.Scan(&rec.ID, &rec.Name, &rec.Config, &rec.Source, &rec.SourceKey,
		&rec.OriginVersion, &rec.EditedAt, &rec.CreatedAt, &rec.UpdatedAt); err != nil {
		return UniverseRecord{}, err
	}
	return rec, nil
}
