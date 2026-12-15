// Character repo (character table in App_Core.db). The character
// package owns semantics; this is SQL only.
//
// One small sheet shape for personas and NPCs. source = ” for
// user-created rows; 'universe:<Name>' marks a card imported from a
// universe folder (source_key = the card file stem).
package storage

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// CharacterRecord is one character sheet row.
type CharacterRecord struct {
	ID                 int64
	Name               string
	Note               string
	Persona            bool
	CreatedBy          string
	Version            string
	Personality        string
	Example            string
	Description        string
	Notes              string
	DescriptionTrigger string // JSON lorebook spec (trigger fields only)
	NotesTrigger       string // JSON lorebook spec (trigger fields only)
	Entries            string // JSON map[string]lorebooks.Spec
	Images             string // JSON []imageasset.Asset
	Tags               []string
	Config             string // JSON object; character package owns the shape
	Source             string
	SourceKey          string
	CreatedAt          int64
	UpdatedAt          int64
}

const characterColumns = `id, name, note, persona, created_by, version,
	personality, example,
	description, notes,
	description_trigger, notes_trigger, entries, images, tags, config,
	source, source_key, created_at, updated_at`

// ListCharacters returns every sheet ordered by name.
func (m *Manager) ListCharacters(ctx context.Context) ([]CharacterRecord, error) {
	rows, err := m.core.QueryContext(ctx,
		`SELECT `+characterColumns+` FROM character ORDER BY name`)
	if err != nil {
		return nil, fmt.Errorf("storage: list characters: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var out []CharacterRecord
	for rows.Next() {
		rec, err := scanCharacter(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan character: %w", err)
		}
		out = append(out, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("storage: list characters: %w", err)
	}
	return out, nil
}

// GetCharacter returns one sheet by id; missing -> ErrNotFound.
func (m *Manager) GetCharacter(ctx context.Context, id int64) (CharacterRecord, error) {
	rec, err := scanCharacter(m.core.QueryRowContext(ctx,
		`SELECT `+characterColumns+` FROM character WHERE id = ?`, id))
	return characterResult(rec, err, fmt.Sprintf("character %d", id))
}

// GetCharacterByName returns one sheet by unique name; missing -> ErrNotFound.
func (m *Manager) GetCharacterByName(ctx context.Context, name string) (CharacterRecord, error) {
	rec, err := scanCharacter(m.core.QueryRowContext(ctx,
		`SELECT `+characterColumns+` FROM character WHERE name = ?`, name))
	return characterResult(rec, err, fmt.Sprintf("character %q", name))
}

// GetCharacterBySource returns an imported sheet by (source, source_key);
// missing -> ErrNotFound.
func (m *Manager) GetCharacterBySource(ctx context.Context, source, key string) (CharacterRecord, error) {
	rec, err := scanCharacter(m.core.QueryRowContext(ctx,
		`SELECT `+characterColumns+` FROM character WHERE source = ? AND source_key = ?`,
		source, key))
	return characterResult(rec, err, fmt.Sprintf("character %q/%q", source, key))
}

// InsertCharacter inserts a new sheet.
func (m *Manager) InsertCharacter(ctx context.Context, rec CharacterRecord) (CharacterRecord, error) {
	now := time.Now().Unix()
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	tags, config, err := characterArgs(rec)
	if err != nil {
		return CharacterRecord{}, err
	}
	res, err := m.core.ExecContext(ctx,
		`INSERT INTO character (name, note, persona, created_by, version,
			personality, example,
			description, notes,
			description_trigger, notes_trigger, entries, images,
			tags, config, source, source_key, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.Name, rec.Note, rec.Persona, rec.CreatedBy, rec.Version,
		rec.Personality, rec.Example,
		rec.Description, rec.Notes,
		rec.DescriptionTrigger, rec.NotesTrigger, rec.Entries, rec.Images,
		tags, config, rec.Source, rec.SourceKey, rec.CreatedAt, rec.UpdatedAt,
	)
	if err != nil {
		return CharacterRecord{}, fmt.Errorf("storage: insert character %q: %w", rec.Name, err)
	}
	rec.ID, err = res.LastInsertId()
	if err != nil {
		return CharacterRecord{}, fmt.Errorf("storage: character id: %w", err)
	}
	return rec, nil
}

// UpdateCharacter replaces a sheet by id (created_at preserved). expected is
// the integer updated_at revision the caller last read (0 = unconditional),
// compared in the same UPDATE, so a stale token loses the write race
// atomically.
//
// Character has no RFC3339 token column and none may be added, so the stored
// integer updated_at doubles as the revision token: it is max(unix_now,
// previous+1), computed in SQL. A rapid burst of writes therefore yields
// second values that run ahead of the wall clock; the column is a revision,
// not a timestamp.
func (m *Manager) UpdateCharacter(ctx context.Context, rec CharacterRecord, expected int64) (CharacterRecord, error) {
	now := time.Now().Unix()
	tags, config, err := characterArgs(rec)
	if err != nil {
		return CharacterRecord{}, err
	}
	res, err := m.core.ExecContext(ctx,
		`UPDATE character SET name=?, note=?, persona=?, created_by=?, version=?,
			personality=?, example=?,
			description=?, notes=?,
			description_trigger=?, notes_trigger=?, entries=?, images=?,
			tags=?, config=?, source=?, source_key=?,
			updated_at = CASE WHEN updated_at >= ? THEN updated_at + 1 ELSE ? END
		 WHERE id = ? AND (? = 0 OR updated_at = ?)`,
		rec.Name, rec.Note, rec.Persona, rec.CreatedBy, rec.Version,
		rec.Personality, rec.Example,
		rec.Description, rec.Notes,
		rec.DescriptionTrigger, rec.NotesTrigger, rec.Entries, rec.Images,
		tags, config, rec.Source, rec.SourceKey,
		now, now, rec.ID, expected, expected,
	)
	if err != nil {
		return CharacterRecord{}, fmt.Errorf("storage: update character %d: %w", rec.ID, err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return CharacterRecord{}, m.missingOrConflict(ctx, "character", rec.ID)
	}
	return m.GetCharacter(ctx, rec.ID)
}

// DeleteCharacter removes a sheet by id; missing -> ErrNotFound.
func (m *Manager) DeleteCharacter(ctx context.Context, id int64) error {
	res, err := m.core.ExecContext(ctx, `DELETE FROM character WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("storage: delete character %d: %w", id, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: character %d: %w", id, ErrNotFound)
	}
	return nil
}

// characterArgs encodes the JSON-bearing columns.
func characterArgs(rec CharacterRecord) (tags, config any, err error) {
	if len(rec.Tags) > 0 {
		b, mErr := json.Marshal(rec.Tags)
		if mErr != nil {
			return nil, nil, fmt.Errorf("storage: character tags: %w", mErr)
		}
		tags = string(b)
	}
	if rec.Config != "" {
		config = rec.Config
	}
	return tags, config, nil
}

func scanCharacter(sc interface{ Scan(dest ...any) error }) (CharacterRecord, error) {
	var rec CharacterRecord
	var tags, config sql.NullString
	var notes, descTrigger, notesTrigger, entries, images sql.NullString
	if err := sc.Scan(&rec.ID, &rec.Name, &rec.Note, &rec.Persona,
		&rec.CreatedBy, &rec.Version,
		&rec.Personality, &rec.Example,
		&rec.Description, &notes,
		&descTrigger, &notesTrigger, &entries, &images,
		&tags, &config, &rec.Source, &rec.SourceKey,
		&rec.CreatedAt, &rec.UpdatedAt); err != nil {
		return CharacterRecord{}, err
	}
	rec.Notes = notes.String
	rec.DescriptionTrigger = descTrigger.String
	rec.NotesTrigger = notesTrigger.String
	rec.Entries = entries.String
	rec.Images = images.String
	if tags.Valid && tags.String != "" {
		if err := json.Unmarshal([]byte(tags.String), &rec.Tags); err != nil {
			return CharacterRecord{}, fmt.Errorf("character %d tags: %w", rec.ID, err)
		}
	}
	rec.Config = config.String
	return rec, nil
}

func characterResult(rec CharacterRecord, err error, label string) (CharacterRecord, error) {
	if errors.Is(err, sql.ErrNoRows) {
		return CharacterRecord{}, fmt.Errorf("storage: %s: %w", label, ErrNotFound)
	}
	if err != nil {
		return CharacterRecord{}, fmt.Errorf("storage: get %s: %w", label, err)
	}
	return rec, nil
}
