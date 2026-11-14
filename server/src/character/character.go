// Package character owns the character manager: the global
// definitional system for personas and NPCs mixed together (spec
// §6 LLM Party participants).
//
// Contract:
//   - One definitional system: a "character" is a character sheet —
//     persona (user-side) and NPC (universe-side) are the same shape,
//     distinguished by usage not schema.
//   - Definitions live globally here; *membership* lives per-chat
//     (the party table in Chat_[ID].db) — chat owns the roster,
//     this package owns the sheets.
//   - Universe folders may ship character cards; they are imported
//     into this library on activation (source = "universe:<Name>").
//
// Dependency rule: referenced by universe (cards), chat (party
// membership) and scroll (party cast block).
package character

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// Character is one character sheet (persona and NPC share the shape).
//
// Sheets are deliberately small: Description is the character data, and
// the two party fields are appends to the app defaults, never a
// replacement prompt.
type Character struct {
	ID          int64    `json:"id"`
	Name        string   `json:"name"`
	Note        string   `json:"note,omitempty"` // meta only, never prompt text
	Description string   `json:"description,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	// PartySingleResponsePre/Post are optional appends for individual
	// generation of this character's reply.
	PartySingleResponsePre  string `json:"party_single_response_pre,omitempty"`
	PartySingleResponsePost string `json:"party_single_response_post,omitempty"`
	// ImageStyle biases image generation for this character.
	ImageStyle string `json:"image_style,omitempty"`
	// Config is an escape hatch for future sheet extensions.
	Config map[string]any `json:"config,omitempty"`
	// Source/SourceKey mark imported universe cards.
	Source    string `json:"source,omitempty"`
	SourceKey string `json:"source_key,omitempty"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

// PromptText reports whether the sheet has prompt-bearing content
// (note/source metadata does not count).
func (c Character) PromptText() bool {
	return strings.TrimSpace(c.Description) != ""
}

// Manager owns global character definitions.
type Manager struct {
	store *storage.Manager
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager { return &Manager{store: store} }

// List returns every sheet ordered by name.
func (m *Manager) List(ctx context.Context) ([]Character, error) {
	recs, err := m.store.ListCharacters(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Character, 0, len(recs))
	for _, rec := range recs {
		c, err := fromRecord(rec)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, nil
}

// Get returns one sheet by id; missing -> storage.ErrNotFound.
func (m *Manager) Get(ctx context.Context, id int64) (Character, error) {
	rec, err := m.store.GetCharacter(ctx, id)
	if err != nil {
		return Character{}, err
	}
	return fromRecord(rec)
}

// GetByName returns one sheet by name; missing -> storage.ErrNotFound.
func (m *Manager) GetByName(ctx context.Context, name string) (Character, error) {
	rec, err := m.store.GetCharacterByName(ctx, strings.TrimSpace(name))
	if err != nil {
		return Character{}, err
	}
	return fromRecord(rec)
}

// Resolve maps names to sheets in order, skipping missing names.
func (m *Manager) Resolve(ctx context.Context, names []string) ([]Character, error) {
	out := make([]Character, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, raw := range names {
		name := strings.TrimSpace(raw)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		c, err := m.GetByName(ctx, name)
		if errors.Is(err, storage.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, nil
}

// Create validates and stores a new sheet.
func (m *Manager) Create(ctx context.Context, c Character) (Character, error) {
	if err := validate(c); err != nil {
		return Character{}, err
	}
	if _, err := m.store.GetCharacterByName(ctx, c.Name); err == nil {
		return Character{}, fmt.Errorf("character %q: %w", c.Name, storage.ErrInUse)
	} else if !errors.Is(err, storage.ErrNotFound) {
		return Character{}, err
	}
	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	saved, err := m.store.InsertCharacter(ctx, rec)
	if err != nil {
		return Character{}, err
	}
	return fromRecord(saved)
}

// Update replaces an existing sheet by id (rename allowed if unique).
func (m *Manager) Update(ctx context.Context, c Character) (Character, error) {
	if err := validate(c); err != nil {
		return Character{}, err
	}
	current, err := m.store.GetCharacter(ctx, c.ID)
	if err != nil {
		return Character{}, err
	}
	if c.Name != current.Name {
		if other, err := m.store.GetCharacterByName(ctx, c.Name); err == nil && other.ID != c.ID {
			return Character{}, fmt.Errorf("character %q: %w", c.Name, storage.ErrInUse)
		} else if err != nil && !errors.Is(err, storage.ErrNotFound) {
			return Character{}, err
		}
	}
	c.Source = current.Source
	c.SourceKey = current.SourceKey
	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	rec.ID = c.ID
	rec.CreatedAt = current.CreatedAt
	saved, err := m.store.UpdateCharacter(ctx, rec)
	if err != nil {
		return Character{}, err
	}
	return fromRecord(saved)
}

// Delete removes a sheet by id. Dangling party/card references are
// tolerated and skipped at use time.
func (m *Manager) Delete(ctx context.Context, id int64) error {
	return m.store.DeleteCharacter(ctx, id)
}

// Import upserts a universe card into the global library. Re-importing
// the same source+key updates in place (idempotent); a name collision
// with a different row returns storage.ErrInUse.
func (m *Manager) Import(ctx context.Context, source, key string, c Character) (Character, error) {
	source = strings.TrimSpace(source)
	key = strings.TrimSpace(key)
	if source == "" || key == "" {
		return Character{}, fmt.Errorf("%w: import source and key are required", apperr.ErrValidation)
	}
	c.ID = 0
	c.Name = strings.TrimSpace(c.Name)
	c.Source = source
	c.SourceKey = key
	if err := validate(c); err != nil {
		return Character{}, err
	}

	existing, err := m.store.GetCharacterBySource(ctx, source, key)
	switch {
	case err == nil:
		c.ID = existing.ID
		c.CreatedAt = existing.CreatedAt
	case errors.Is(err, storage.ErrNotFound):
		if other, nameErr := m.store.GetCharacterByName(ctx, c.Name); nameErr == nil {
			return Character{}, fmt.Errorf("character %q already exists (id %d): %w",
				c.Name, other.ID, storage.ErrInUse)
		} else if !errors.Is(nameErr, storage.ErrNotFound) {
			return Character{}, nameErr
		}
	default:
		return Character{}, err
	}

	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	if c.ID > 0 {
		saved, err := m.store.UpdateCharacter(ctx, rec)
		if err != nil {
			return Character{}, err
		}
		return fromRecord(saved)
	}
	saved, err := m.store.InsertCharacter(ctx, rec)
	if err != nil {
		return Character{}, err
	}
	return fromRecord(saved)
}

// validate enforces the sheet contract: name required, config JSON object.
func validate(c Character) error {
	if strings.TrimSpace(c.Name) == "" {
		return fmt.Errorf("%w: character name is required", apperr.ErrValidation)
	}
	return nil
}

func toRecord(c Character) (storage.CharacterRecord, error) {
	var config string
	if len(c.Config) > 0 {
		b, err := json.Marshal(c.Config)
		if err != nil {
			return storage.CharacterRecord{}, fmt.Errorf("character: config: %w", err)
		}
		config = string(b)
	}
	return storage.CharacterRecord{
		ID: c.ID, Name: c.Name, Note: c.Note, Description: c.Description,
		PartySingleResponsePre:  c.PartySingleResponsePre,
		PartySingleResponsePost: c.PartySingleResponsePost,
		ImageStyle:              c.ImageStyle, Tags: c.Tags, Config: config,
		Source: c.Source, SourceKey: c.SourceKey, CreatedAt: c.CreatedAt,
	}, nil
}

func fromRecord(rec storage.CharacterRecord) (Character, error) {
	c := Character{
		ID: rec.ID, Name: rec.Name, Note: rec.Note, Description: rec.Description,
		PartySingleResponsePre:  rec.PartySingleResponsePre,
		PartySingleResponsePost: rec.PartySingleResponsePost,
		ImageStyle:              rec.ImageStyle, Tags: rec.Tags,
		Source: rec.Source, SourceKey: rec.SourceKey,
		CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
	}
	if strings.TrimSpace(rec.Config) != "" {
		if err := json.Unmarshal([]byte(rec.Config), &c.Config); err != nil {
			return Character{}, fmt.Errorf("character %d config: %w", rec.ID, err)
		}
	}
	return c, nil
}
