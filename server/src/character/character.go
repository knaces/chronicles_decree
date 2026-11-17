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
	"path/filepath"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/storage"
)

// Character is one character sheet (persona and NPC share the shape).
//
// Characters are specialized lorebooks. Description and Notes are plain
// text; their triggers are stored as lorebook specs so Scroll can insert
// them through the normal reference pipeline. Entries is the optional
// escape hatch for full custom lorebook entries.
type Character struct {
	ID          int64    `json:"id"`
	Name        string   `json:"name"`
	Note        string   `json:"note,omitempty"`    // meta only, never prompt text
	Persona     bool     `json:"persona,omitempty"` // self/player character
	Description string   `json:"description,omitempty"`
	Notes       string   `json:"notes,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	// DescriptionTrigger / NotesTrigger hold the lorebook trigger fields
	// only (Description is sourced from the text fields above).
	DescriptionTrigger *lorebooks.Spec           `json:"description_trigger,omitempty"`
	NotesTrigger       *lorebooks.Spec           `json:"notes_trigger,omitempty"`
	Entries            map[string]lorebooks.Spec `json:"entries,omitempty"`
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
	clock func() time.Time
}

// New wraps a storage manager.
func New(store *storage.Manager) *Manager {
	return &Manager{store: store, clock: time.Now}
}

// SetClock overrides the creation-time source (tests pin the date code).
func (m *Manager) SetClock(fn func() time.Time) {
	if fn != nil {
		m.clock = fn
	}
}

func (m *Manager) now() time.Time {
	if m.clock != nil {
		return m.clock()
	}
	return time.Now()
}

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

// Create validates and stores a new sheet. The incoming name is a
// display name; the creation-day prefix is stamped here.
func (m *Manager) Create(ctx context.Context, c Character) (Character, error) {
	display := strings.TrimSpace(c.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, err
	}
	c.Name = identity.Canonical(identity.Prefix(m.now()), display)
	return m.create(ctx, c)
}

// create inserts an already-canonical sheet.
func (m *Manager) create(ctx context.Context, c Character) (Character, error) {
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

// Update replaces an existing sheet by id. The prefix is immutable: the
// incoming name is a display name and keeps the stored creation code.
func (m *Manager) Update(ctx context.Context, c Character) (Character, error) {
	current, err := m.store.GetCharacter(ctx, c.ID)
	if err != nil {
		return Character{}, err
	}
	currentSheet, err := fromRecord(current)
	if err != nil {
		return Character{}, err
	}
	display := identity.DisplayName(strings.TrimSpace(c.Name))
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, err
	}
	code := identity.CodeOf(currentSheet.Name)
	if code == "" {
		code = identity.Prefix(m.now())
	}
	c.Name = identity.Canonical(code, display)
	return m.update(ctx, c, currentSheet)
}

func (m *Manager) update(ctx context.Context, c, current Character) (Character, error) {
	if err := validate(c); err != nil {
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

// ImportSheet installs one shared sheet into the library. mode is
// skip|overwrite|copy; copy renames with a numeric suffix. Imported
// sheets lose any universe provenance (source/source_key).
func (m *Manager) ImportSheet(ctx context.Context, c Character, mode string) (Character, string, error) {
	c.ID = 0
	c.Source = ""
	c.SourceKey = ""
	name := strings.TrimSpace(c.Name)
	if name == "" {
		return Character{}, "", fmt.Errorf("%w: character name is required", apperr.ErrValidation)
	}
	// Hand-made sheets may lack the prefix: stamp the import day.
	if identity.HasPrefix(name) {
		if err := identity.ValidateDisplay(identity.DisplayName(name)); err != nil {
			return Character{}, "", err
		}
	} else {
		if err := identity.ValidateDisplay(name); err != nil {
			return Character{}, "", err
		}
		name = identity.Canonical(identity.Prefix(m.now()), name)
	}
	c.Name = name
	if err := normalizeCharacter(&c); err != nil {
		return Character{}, "", err
	}

	existing, err := m.GetByName(ctx, name)
	if err != nil && !errors.Is(err, storage.ErrNotFound) {
		return Character{}, "", err
	}
	if err == nil {
		same, ferr := identity.Same(sheetForFingerprint(c), sheetForFingerprint(existing))
		if ferr != nil {
			return Character{}, "", ferr
		}
		switch {
		case same:
			// The same file imported twice: never create a copy.
			return existing, "duplicate", nil
		case mode == "skip":
			return existing, "skipped", nil
		case mode == "copy":
			code := identity.CodeOf(name)
			if len(code) < 3 {
				code = identity.Prefix(m.now())
			}
			allocated, aerr := identity.Allocate(code, identity.DisplayName(name), m.nameTaken(ctx))
			if aerr != nil {
				return Character{}, "", aerr
			}
			c.Name = allocated
			saved, cerr := m.create(ctx, c)
			return saved, "renamed", cerr
		case mode == "overwrite":
			c.ID = existing.ID
			saved, uerr := m.update(ctx, c, existing)
			return saved, "overwritten", uerr
		default:
			return Character{}, "", fmt.Errorf("character %q: %w", name, storage.ErrInUse)
		}
	}
	saved, err := m.create(ctx, c)
	return saved, "added", err
}

// nameTaken reports whether a canonical name exists (copy allocation).
func (m *Manager) nameTaken(ctx context.Context) func(string) bool {
	return func(candidate string) bool {
		_, err := m.store.GetCharacterByName(ctx, candidate)
		return err == nil
	}
}

// sheetForFingerprint drops volatile fields so a re-import of the same
// content compares equal.
func sheetForFingerprint(c Character) Character {
	c.ID = 0
	c.Source = ""
	c.SourceKey = ""
	c.CreatedAt = 0
	c.UpdatedAt = 0
	return c
}

// AssetDir is the reserved per-character asset directory used by bundles
// for associated images (<data>/characters/<slug>). No producer exists
// yet; the directory is created on import when the bundle has images.
func (m *Manager) AssetDir(name string) string {
	return filepath.Join(m.store.DataDir(), "characters", slugify(name))
}

func slugify(name string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '-', r == '_':
			b.WriteRune(r)
		case r == ' ':
			b.WriteRune('-')
		default:
			b.WriteRune('_')
		}
	}
	out := strings.Trim(b.String(), "-_")
	if out == "" {
		return "character"
	}
	return out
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
	display := identity.DisplayName(c.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return Character{}, err
	}

	existing, err := m.store.GetCharacterBySource(ctx, source, key)
	switch {
	case err == nil:
		c.ID = existing.ID
		c.CreatedAt = existing.CreatedAt
		// Keep the original creation code; the card may rename the display.
		code := identity.CodeOf(existing.Name)
		if code == "" {
			code = identity.Prefix(m.now())
		}
		c.Name = identity.Canonical(code, display)
	case errors.Is(err, storage.ErrNotFound):
		c.Name = identity.Canonical(identity.Prefix(m.now()), display)
		if other, nameErr := m.store.GetCharacterByName(ctx, c.Name); nameErr == nil {
			return Character{}, fmt.Errorf("character %q already exists (id %d): %w",
				c.Name, other.ID, storage.ErrInUse)
		} else if !errors.Is(nameErr, storage.ErrNotFound) {
			return Character{}, nameErr
		}
	default:
		return Character{}, err
	}
	if err := validate(c); err != nil {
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

func boolPtr(v bool) *bool { return &v }
func intPtr(v int) *int    { return &v }

func defaultDescriptionTrigger() lorebooks.Spec {
	return lorebooks.Spec{
		Enabled:     boolPtr(true),
		OnTurnCount: intPtr(1),
		Keyword:     &lorebooks.Keyword{},
		Scope:       lorebooks.ScopeSpec{Chat: boolPtr(true), ActiveParty: boolPtr(true)},
	}
}

func defaultNotesTrigger(display string) lorebooks.Spec {
	return lorebooks.Spec{
		Enabled:   boolPtr(true),
		Transient: true,
		Keyword:   &lorebooks.Keyword{List: []string{display}, Fuzzy: boolPtr(true)},
		Scope:     lorebooks.ScopeSpec{Chat: boolPtr(true), ActiveParty: boolPtr(false)},
	}
}

// normalizeCharacter applies the two required-entry defaults and validates
// the trigger/entry specs. Trigger descriptions are cleared before storage;
// the text fields remain the single source of truth.
func normalizeCharacter(c *Character) error {
	if err := validate(*c); err != nil {
		return err
	}
	display := identity.DisplayName(c.Name)

	if c.DescriptionTrigger == nil {
		spec := defaultDescriptionTrigger()
		c.DescriptionTrigger = &spec
	} else {
		spec := *c.DescriptionTrigger
		if spec.Keyword == nil {
			spec.Keyword = &lorebooks.Keyword{}
		}
		if spec.OnTurnCount == nil {
			spec.OnTurnCount = intPtr(1)
		}
		c.DescriptionTrigger = &spec
	}
	if text := strings.TrimSpace(c.Description); text != "" {
		c.DescriptionTrigger.Description = text
	}
	if err := validateTrigger(*c.DescriptionTrigger, display+" description"); err != nil {
		return fmt.Errorf("%w: description: %v", apperr.ErrValidation, err)
	}
	c.DescriptionTrigger.Description = ""

	if c.NotesTrigger == nil {
		spec := defaultNotesTrigger(display)
		c.NotesTrigger = &spec
	} else {
		spec := *c.NotesTrigger
		if spec.Keyword == nil {
			spec.Keyword = &lorebooks.Keyword{}
		}
		if len(spec.Keyword.List) == 0 && strings.TrimSpace(display) != "" {
			spec.Keyword.List = []string{display}
			if spec.Keyword.Fuzzy == nil {
				spec.Keyword.Fuzzy = boolPtr(true)
			}
		}
		c.NotesTrigger = &spec
	}
	if text := strings.TrimSpace(c.Notes); text != "" {
		c.NotesTrigger.Description = text
	}
	if err := validateTrigger(*c.NotesTrigger, display+" notes"); err != nil {
		return fmt.Errorf("%w: notes: %v", apperr.ErrValidation, err)
	}
	c.NotesTrigger.Description = ""

	for name, spec := range c.Entries {
		key := strings.TrimSpace(name)
		if key == "" {
			return fmt.Errorf("%w: character entry name is required", apperr.ErrValidation)
		}
		if spec.Keyword == nil {
			spec.Keyword = &lorebooks.Keyword{}
		}
		if strings.TrimSpace(spec.Description) == "" {
			return fmt.Errorf("%w: entry %q: description is required", apperr.ErrValidation, key)
		}
		if err := validateTrigger(spec, key); err != nil {
			return fmt.Errorf("%w: entry %q: %v", apperr.ErrValidation, key, err)
		}
		if key != name {
			delete(c.Entries, name)
			c.Entries[key] = spec
		} else {
			c.Entries[name] = spec
		}
	}
	return nil
}

func validateTrigger(spec lorebooks.Spec, name string) error {
	if strings.TrimSpace(spec.Description) == "" {
		spec.Description = name
	}
	_, err := spec.Normalize(name)
	return err
}

func toRecord(c Character) (storage.CharacterRecord, error) {
	if err := normalizeCharacter(&c); err != nil {
		return storage.CharacterRecord{}, err
	}
	var config string
	if len(c.Config) > 0 {
		b, err := json.Marshal(c.Config)
		if err != nil {
			return storage.CharacterRecord{}, fmt.Errorf("character: config: %w", err)
		}
		config = string(b)
	}
	triggers := func(spec *lorebooks.Spec) string {
		if spec == nil {
			return ""
		}
		b, err := json.Marshal(spec)
		if err != nil {
			return ""
		}
		return string(b)
	}
	entries := ""
	if len(c.Entries) > 0 {
		b, err := json.Marshal(c.Entries)
		if err != nil {
			return storage.CharacterRecord{}, fmt.Errorf("character: entries: %w", err)
		}
		entries = string(b)
	}
	return storage.CharacterRecord{
		ID: c.ID, Name: c.Name, Note: c.Note, Persona: c.Persona,
		Description: c.Description, Notes: c.Notes,
		DescriptionTrigger: triggers(c.DescriptionTrigger),
		NotesTrigger:       triggers(c.NotesTrigger),
		Entries:            entries,
		Tags:               c.Tags, Config: config,
		Source: c.Source, SourceKey: c.SourceKey, CreatedAt: c.CreatedAt,
	}, nil
}

func fromRecord(rec storage.CharacterRecord) (Character, error) {
	c := Character{
		ID: rec.ID, Name: rec.Name, Note: rec.Note, Persona: rec.Persona,
		Description: rec.Description, Notes: rec.Notes,
		Tags:      rec.Tags,
		Source:    rec.Source,
		SourceKey: rec.SourceKey,
		CreatedAt: rec.CreatedAt, UpdatedAt: rec.UpdatedAt,
	}
	if strings.TrimSpace(rec.Config) != "" {
		if err := json.Unmarshal([]byte(rec.Config), &c.Config); err != nil {
			return Character{}, fmt.Errorf("character %d config: %w", rec.ID, err)
		}
	}
	if strings.TrimSpace(rec.DescriptionTrigger) != "" {
		if err := json.Unmarshal([]byte(rec.DescriptionTrigger), &c.DescriptionTrigger); err != nil {
			return Character{}, fmt.Errorf("character %d description trigger: %w", rec.ID, err)
		}
	}
	if strings.TrimSpace(rec.NotesTrigger) != "" {
		if err := json.Unmarshal([]byte(rec.NotesTrigger), &c.NotesTrigger); err != nil {
			return Character{}, fmt.Errorf("character %d notes trigger: %w", rec.ID, err)
		}
	}
	if strings.TrimSpace(rec.Entries) != "" {
		if err := json.Unmarshal([]byte(rec.Entries), &c.Entries); err != nil {
			return Character{}, fmt.Errorf("character %d entries: %w", rec.ID, err)
		}
	}
	return c, nil
}
