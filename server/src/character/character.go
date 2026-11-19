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
	"os"
	"path/filepath"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/library"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/notify"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/storage"
)

// Character is one character sheet (persona and NPC share the shape).
//
// Characters are specialized lorebooks. Description and Notes are prose
// blocks; each carries its own content plus the lorebook trigger fields
// that place it, so one object is the whole entry. Entries is the
// optional escape hatch for full custom lorebook entries.
type Character struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// Note is meta text only; it never reaches the prompt.
	Note string `json:"note,omitempty"`
	// Flat metadata, matching the universe card style.
	CreatedBy string   `json:"created_by,omitempty"`
	Version   string   `json:"version,omitempty"`
	Tags      []string `json:"tags,omitempty"`
	// Persona marks a self/player character.
	Persona bool `json:"persona,omitempty"`
	// Personality/Example are plain party-generation text. They are not
	// lorebook entries; description/notes/entries stay in the G5 pipeline.
	Personality string `json:"personality,omitempty"`
	Example     string `json:"example,omitempty"`
	// Description and Notes always render as objects; missing fields
	// take the documented defaults (see Entry).
	Description Entry                     `json:"description"`
	Notes       Entry                     `json:"notes"`
	Entries     map[string]lorebooks.Spec `json:"entries,omitempty"`
	// Images is the tagged gallery; the first asset is the default
	// avatar. Files live under the per-character asset directory.
	Images []imageasset.Asset `json:"images,omitempty"`
	// Config is an escape hatch for future sheet extensions.
	Config map[string]any `json:"config,omitempty"`
	// Source/SourceKey mark imported universe cards.
	Source    string `json:"source,omitempty"`
	SourceKey string `json:"source_key,omitempty"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

// Entry is one prose block (description or notes): its content plus the
// lorebook trigger fields that place it. Every field is optional on
// input; normalizeSheet fills the documented defaults:
//
//	description: enabled, always (on_turn_count 1), chat + active_party
//	notes:       enabled, transient, fuzzy character-name keyword
type Entry struct {
	// Content is the prompt text; empty content never renders.
	Content          string                `json:"content"`
	Enabled          *bool                 `json:"enabled,omitempty"`
	Transient        *bool                 `json:"transient,omitempty"`
	Priority         *int                  `json:"priority,omitempty"`
	IgnoreBudget     bool                  `json:"ignore_budget,omitempty"`
	Scope            *lorebooks.ScopeSpec  `json:"scope,omitempty"`
	TurnType         string                `json:"turn_type,omitempty"`
	MatchTurns       *int                  `json:"match_turns,omitempty"`
	MatchTokenWindow *int                  `json:"match_token_window,omitempty"`
	MatchCooldown    *int                  `json:"match_cooldown,omitempty"`
	OnTurnCount      *int                  `json:"on_turn_count,omitempty"`
	Keyword          *lorebooks.Keyword    `json:"keyword,omitempty"`
	ScoreMatch       *lorebooks.ScoreMatch `json:"score_match,omitempty"`
	Probability      *float64              `json:"probability,omitempty"`
}

// Spec renders the entry in the shared lorebook shape (content becomes
// the reference description).
func (e Entry) Spec() lorebooks.Spec {
	spec := lorebooks.Spec{
		Enabled:          e.Enabled,
		Description:      e.Content,
		Priority:         e.Priority,
		IgnoreBudget:     e.IgnoreBudget,
		TurnType:         e.TurnType,
		MatchTurns:       e.MatchTurns,
		MatchTokenWindow: e.MatchTokenWindow,
		MatchCooldown:    e.MatchCooldown,
		OnTurnCount:      e.OnTurnCount,
		Keyword:          e.Keyword,
		ScoreMatch:       e.ScoreMatch,
		Probability:      e.Probability,
	}
	if e.Transient != nil {
		spec.Transient = *e.Transient
	}
	if e.Scope != nil {
		spec.Scope = *e.Scope
	}
	return spec
}

// entryFromSpec rebuilds an entry from the stored trigger spec plus the
// plain-text column (the trigger's description is never persisted).
// transient is the stored three-state value: nil means "not set".
func entryFromSpec(content string, spec lorebooks.Spec, transient *bool) Entry {
	entry := Entry{
		Content:          content,
		Enabled:          spec.Enabled,
		Transient:        transient,
		Priority:         spec.Priority,
		IgnoreBudget:     spec.IgnoreBudget,
		TurnType:         spec.TurnType,
		MatchTurns:       spec.MatchTurns,
		MatchTokenWindow: spec.MatchTokenWindow,
		MatchCooldown:    spec.MatchCooldown,
		OnTurnCount:      spec.OnTurnCount,
		Keyword:          spec.Keyword,
		Probability:      spec.Probability,
	}
	scope := spec.Scope
	entry.Scope = &scope
	if spec.ScoreMatch != nil {
		score := *spec.ScoreMatch
		entry.ScoreMatch = &score
	}
	return entry
}

// PromptText reports whether the sheet has prompt-bearing content
// (note/source metadata does not count).
func (c Character) PromptText() bool {
	return strings.TrimSpace(c.Description.Content) != ""
}

// Manager owns global character definitions.
type Manager struct {
	store        *storage.Manager
	clock        func() time.Time
	templateRoot string
	notify.Publisher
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
	for _, name := range refs.Normalize(names) {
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
	out, err := fromRecord(saved)
	if err != nil {
		return Character{}, err
	}
	m.emitChanged()
	return out, nil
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
	// A sheet write that omits images (nil) keeps the gallery; the
	// per-image routes own changes, and an explicit [] clears it.
	if c.Images == nil {
		c.Images = current.Images
	}
	rec, err := toRecord(c)
	if err != nil {
		return Character{}, err
	}
	rec.ID = c.ID
	rec.CreatedAt = current.CreatedAt
	rollback := m.moveAssetDir(m.AssetDir(current.Name), m.AssetDir(c.Name))
	saved, err := m.store.UpdateCharacter(ctx, rec)
	if err != nil {
		rollback()
		return Character{}, err
	}
	out, err := fromRecord(saved)
	if err != nil {
		return Character{}, err
	}
	m.emitChanged()
	return out, nil
}

// Delete removes a sheet by id and its gallery directory. Dangling
// party/card references are tolerated and skipped at use time.
func (m *Manager) Delete(ctx context.Context, id int64) error {
	sheet, err := m.Get(ctx, id)
	if err != nil {
		return err
	}
	if err := m.store.DeleteCharacter(ctx, id); err != nil {
		return err
	}
	_ = os.RemoveAll(m.ImageDir(sheet))
	m.emitChanged()
	return nil
}

// emitChanged reports a library write. Character sheets feed the G5
// lorebook references and the party cast, so every write rebuilds open
// sessions.
func (m *Manager) emitChanged() {
	m.Emit(notify.Change{Kind: notify.KindCharacters})
}

// ImportSheet installs one shared sheet into the library. mode is
// skip|overwrite|copy; copy renames with a numeric suffix. Imported
// sheets lose any universe provenance (source/source_key).
func (m *Manager) ImportSheet(ctx context.Context, c Character, mode library.Mode) (Character, library.Action, error) {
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
		decision, derr := library.Resolve(true, same,
			identity.CanUpgrade(c.CreatedBy, c.Version, existing.CreatedBy, existing.Version),
			mode, func() (string, error) {
				code := identity.CodeOf(name)
				if len(code) > 3 {
					code = code[:3]
				}
				if len(code) < 3 {
					code = identity.Prefix(m.now())
				}
				return identity.Allocate(code, identity.DisplayName(name), m.nameTaken(ctx))
			})
		if derr != nil {
			return Character{}, "", derr
		}
		switch decision.Action {
		case library.ActionDuplicate, library.ActionSkipped:
			return existing, decision.Action, nil
		case library.ActionUpdated, library.ActionOverwritten:
			c.ID = existing.ID
			saved, uerr := m.update(ctx, c, existing)
			return saved, decision.Action, uerr
		case library.ActionRenamed:
			c.Name = decision.Name
			saved, cerr := m.create(ctx, c)
			return saved, decision.Action, cerr
		default:
			return Character{}, "", fmt.Errorf("character %q: %w", name, storage.ErrInUse)
		}
	}
	saved, err := m.create(ctx, c)
	return saved, library.ActionAdded, err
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

// AssetDir is the per-character asset directory for gallery images
// (<data>/characters/<slug>). Uploads and bundles both use it; a rename
// moves it with the sheet.
func (m *Manager) AssetDir(name string) string {
	return filepath.Join(m.store.DataDir(), "characters", library.Slug(name, "character"))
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
		out, err := fromRecord(saved)
		if err != nil {
			return Character{}, err
		}
		m.emitChanged()
		return out, nil
	}
	saved, err := m.store.InsertCharacter(ctx, rec)
	if err != nil {
		return Character{}, err
	}
	out, err := fromRecord(saved)
	if err != nil {
		return Character{}, err
	}
	m.emitChanged()
	return out, nil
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

// Sheet entry kinds select the default trigger shape.
const (
	entryDescription = iota
	entryNotes
)

// normalizeSheetEntry fills every missing field with the documented
// default. Content is never touched.
func normalizeSheetEntry(entry *Entry, kind int, display string) {
	if entry.Enabled == nil {
		entry.Enabled = boolPtr(true)
	}
	if entry.Keyword == nil {
		entry.Keyword = &lorebooks.Keyword{}
	}
	if entry.Keyword.List == nil {
		// Keep the wire shape stable: an empty keyword list is [] not null.
		entry.Keyword.List = []string{}
	}
	if entry.Scope == nil {
		entry.Scope = &lorebooks.ScopeSpec{}
	}
	switch kind {
	case entryNotes:
		if entry.Transient == nil {
			entry.Transient = boolPtr(true)
		}
		if len(entry.Keyword.List) == 0 && strings.TrimSpace(display) != "" {
			entry.Keyword.List = []string{display}
		}
		if entry.Keyword.Fuzzy == nil {
			entry.Keyword.Fuzzy = boolPtr(true)
		}
		if entry.Scope.Chat == nil {
			entry.Scope.Chat = boolPtr(true)
		}
		if entry.Scope.ActiveParty == nil {
			entry.Scope.ActiveParty = boolPtr(false)
		}
	default:
		if entry.OnTurnCount == nil {
			entry.OnTurnCount = intPtr(1)
		}
		if entry.Keyword.Fuzzy == nil {
			entry.Keyword.Fuzzy = boolPtr(false)
		}
		if entry.Scope.Chat == nil {
			entry.Scope.Chat = boolPtr(true)
		}
		if entry.Scope.ActiveParty == nil {
			entry.Scope.ActiveParty = boolPtr(true)
		}
	}
}

// validateSheetEntry runs the shared lorebook contract against the
// entry's trigger fields. Empty content is allowed (it simply never
// renders); a synthetic description satisfies the required-field check.
func validateSheetEntry(entry Entry, name string) error {
	spec := entry.Spec()
	if strings.TrimSpace(spec.Description) == "" {
		spec.Description = name
	}
	if spec.Keyword == nil {
		spec.Keyword = &lorebooks.Keyword{}
	}
	_, err := spec.Normalize(name)
	return err
}

// normalizeCharacter applies the description/notes defaults and validates
// the trigger/entry specs. Contents remain the single source of truth;
// stored trigger JSON never carries the description.
func normalizeCharacter(c *Character) error {
	if err := validate(*c); err != nil {
		return err
	}
	display := identity.DisplayName(c.Name)

	normalizeSheetEntry(&c.Description, entryDescription, display)
	if err := validateSheetEntry(c.Description, display+" description"); err != nil {
		return fmt.Errorf("%w: description: %v", apperr.ErrValidation, err)
	}

	normalizeSheetEntry(&c.Notes, entryNotes, display)
	if err := validateSheetEntry(c.Notes, display+" notes"); err != nil {
		return fmt.Errorf("%w: notes: %v", apperr.ErrValidation, err)
	}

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
	images, err := imageasset.Normalize(c.Images)
	if err != nil {
		return fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	c.Images = images
	return nil
}

func validateTrigger(spec lorebooks.Spec, name string) error {
	if strings.TrimSpace(spec.Description) == "" {
		spec.Description = name
	}
	_, err := spec.Normalize(name)
	return err
}

// storedEntry is the trigger JSON shape. The explicit transient pointer
// preserves the difference between "unset" and false (the shared Spec
// uses a plain bool with omitempty).
type storedEntry struct {
	lorebooks.Spec
	Transient *bool `json:"transient,omitempty"`
}

// triggerJSON stores an entry's trigger fields only: the description is
// the plain-text column, never duplicated into the JSON.
func triggerJSON(entry Entry) (string, error) {
	spec := entry.Spec()
	spec.Description = ""
	b, err := json.Marshal(storedEntry{Spec: spec, Transient: entry.Transient})
	if err != nil {
		return "", err
	}
	return string(b), nil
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
	descriptionTrigger, err := triggerJSON(c.Description)
	if err != nil {
		return storage.CharacterRecord{}, fmt.Errorf("character: description trigger: %w", err)
	}
	notesTrigger, err := triggerJSON(c.Notes)
	if err != nil {
		return storage.CharacterRecord{}, fmt.Errorf("character: notes trigger: %w", err)
	}
	entries := ""
	if len(c.Entries) > 0 {
		b, err := json.Marshal(c.Entries)
		if err != nil {
			return storage.CharacterRecord{}, fmt.Errorf("character: entries: %w", err)
		}
		entries = string(b)
	}
	images := ""
	if len(c.Images) > 0 {
		b, err := json.Marshal(c.Images)
		if err != nil {
			return storage.CharacterRecord{}, fmt.Errorf("character: images: %w", err)
		}
		images = string(b)
	}
	return storage.CharacterRecord{
		ID: c.ID, Name: c.Name, Note: c.Note, Persona: c.Persona,
		CreatedBy: c.CreatedBy, Version: c.Version,
		Personality: strings.TrimSpace(c.Personality), Example: strings.TrimSpace(c.Example),
		Description: c.Description.Content, Notes: c.Notes.Content,
		DescriptionTrigger: descriptionTrigger,
		NotesTrigger:       notesTrigger,
		Entries:            entries,
		Images:             images,
		Tags:               c.Tags, Config: config,
		Source: c.Source, SourceKey: c.SourceKey, CreatedAt: c.CreatedAt,
	}, nil
}

// fromRecord rebuilds a sheet and fills entry defaults so legacy rows and
// hand-written JSON still return complete description/notes objects.
func fromRecord(rec storage.CharacterRecord) (Character, error) {
	c := Character{
		ID: rec.ID, Name: rec.Name, Note: rec.Note, Persona: rec.Persona,
		CreatedBy: rec.CreatedBy, Version: rec.Version,
		Personality: rec.Personality, Example: rec.Example,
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
	description := storedEntry{}
	if strings.TrimSpace(rec.DescriptionTrigger) != "" {
		if err := json.Unmarshal([]byte(rec.DescriptionTrigger), &description); err != nil {
			return Character{}, fmt.Errorf("character %d description trigger: %w", rec.ID, err)
		}
	}
	notes := storedEntry{}
	if strings.TrimSpace(rec.NotesTrigger) != "" {
		if err := json.Unmarshal([]byte(rec.NotesTrigger), &notes); err != nil {
			return Character{}, fmt.Errorf("character %d notes trigger: %w", rec.ID, err)
		}
	}
	c.Description = entryFromSpec(rec.Description, description.Spec, description.Transient)
	c.Notes = entryFromSpec(rec.Notes, notes.Spec, notes.Transient)
	display := identity.DisplayName(c.Name)
	normalizeSheetEntry(&c.Description, entryDescription, display)
	normalizeSheetEntry(&c.Notes, entryNotes, display)
	if strings.TrimSpace(rec.Entries) != "" {
		if err := json.Unmarshal([]byte(rec.Entries), &c.Entries); err != nil {
			return Character{}, fmt.Errorf("character %d entries: %w", rec.ID, err)
		}
	}
	if strings.TrimSpace(rec.Images) != "" {
		if err := json.Unmarshal([]byte(rec.Images), &c.Images); err != nil {
			return Character{}, fmt.Errorf("character %d images: %w", rec.ID, err)
		}
	}
	return c, nil
}
