package character

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/lorebooks"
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
	// UpdatedAtToken is the RFC3339Nano write token carried in an exported
	// sheet envelope. It is envelope-only: the integer updated_at above keeps
	// its display shape. Empty means the envelope has no token yet.
	UpdatedAtToken string `json:"updated_at_token,omitempty"`
	// ExpectedUpdatedAt is request-only: the integer updated_at revision the
	// caller last read, carried as an opaque string. A non-empty value makes
	// the write conditional; it is never persisted or echoed.
	ExpectedUpdatedAt string `json:"expected_updated_at,omitempty"`
	// Created is the decoded creation date (YYYY-MM-DD) from the name's
	// date code. It is derived on read and never stored.
	Created string `json:"created,omitempty"`
}

// Entry is one prose block (description or notes): its content plus the
// lorebook trigger fields that place it. Every field is optional on
// input; normalizeSheet fills the documented defaults:
//
//	description: enabled, always (on_turn_count 1), chat + active_party
//	notes:       enabled, transient, fuzzy character-name keyword
type Entry struct {
	// Content is the prompt text; empty content never renders.
	Content          string               `json:"content"`
	Enabled          *bool                `json:"enabled,omitempty"`
	Transient        *bool                `json:"transient,omitempty"`
	Priority         *int                 `json:"priority,omitempty"`
	IgnoreBudget     bool                 `json:"ignore_budget,omitempty"`
	Scope            *lorebooks.ScopeSpec `json:"scope,omitempty"`
	TurnType         string               `json:"turn_type,omitempty"`
	MatchTurns       *int                 `json:"match_turns,omitempty"`
	MatchTokenWindow *int                 `json:"match_token_window,omitempty"`

	OnTurnCount *int                  `json:"on_turn_count,omitempty"`
	Keyword     *lorebooks.Keyword    `json:"keyword,omitempty"`
	ScoreMatch  *lorebooks.ScoreMatch `json:"score_match,omitempty"`
	Probability *float64              `json:"probability,omitempty"`
}

// Spec renders the entry in the shared lorebook shape (content becomes
// the reference description). The sheet's flat trigger fields are the
// authoring surface; the stored/engine shape is the canonical `match` block.
func (e Entry) Spec() lorebooks.Spec {
	spec := lorebooks.Spec{
		Enabled:      e.Enabled,
		Description:  e.Content,
		Priority:     e.Priority,
		IgnoreBudget: e.IgnoreBudget,
		TurnType:     e.TurnType,
		OnTurnCount:  e.OnTurnCount,
		Probability:  e.Probability,
		Match: &lorebooks.MatchSpec{
			MatchTurns:       e.MatchTurns,
			MatchTokenWindow: e.MatchTokenWindow,
			Keyword:          e.Keyword,
			ScoreMatch:       scoreSpec(e.ScoreMatch),
		},
	}
	if e.Transient != nil {
		spec.Transient = *e.Transient
	}
	if e.Scope != nil {
		spec.Scope = *e.Scope
	}
	return spec
}

// scoreSpec folds the sheet's flat BM25 knobs into the nested score block.
func scoreSpec(score *lorebooks.ScoreMatch) *lorebooks.ScoreSpec {
	if score == nil {
		return nil
	}
	return &lorebooks.ScoreSpec{BM25: &lorebooks.BM25Spec{K: score.K, B: score.B, TopK: score.TopK}}
}

// entryFromSpec rebuilds an entry from the stored trigger spec plus the
// plain-text column (the trigger's description is never persisted).
// transient is the stored three-state value: nil means "not set".
func entryFromSpec(content string, spec lorebooks.Spec, transient *bool) Entry {
	entry := Entry{
		Content:      content,
		Enabled:      spec.Enabled,
		Transient:    transient,
		Priority:     spec.Priority,
		IgnoreBudget: spec.IgnoreBudget,
		TurnType:     spec.TurnType,
		OnTurnCount:  spec.OnTurnCount,
		Probability:  spec.Probability,
	}
	scope := spec.Scope
	entry.Scope = &scope
	if match := spec.Match; match != nil {
		entry.MatchTurns = match.MatchTurns
		entry.MatchTokenWindow = match.MatchTokenWindow
		entry.Keyword = match.Keyword
		if match.ScoreMatch != nil && match.ScoreMatch.BM25 != nil {
			entry.ScoreMatch = &lorebooks.ScoreMatch{
				K: match.ScoreMatch.BM25.K, B: match.ScoreMatch.BM25.B, TopK: match.ScoreMatch.BM25.TopK,
			}
		}
	}
	return entry
}

// PromptText reports whether the sheet has prompt-bearing content
// (note/source metadata does not count).
func (c Character) PromptText() bool {
	return strings.TrimSpace(c.Description.Content) != ""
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

// EntryKind selects the documented defaults for one prose block. The
// library sheet and universe character cards share the same shape, so the
// card authoring path normalizes through the same kinds.
type EntryKind int

const (
	// EntryDescription is always-on, scope chat + active party.
	EntryDescription EntryKind = iota
	// EntryNotes is transient with a fuzzy character-name keyword.
	EntryNotes
)

// Sheet entry kinds select the default trigger shape.
const (
	entryDescription = int(EntryDescription)
	entryNotes       = int(EntryNotes)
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
			// {{self}} resolves to the character name at match time, so a
			// renamed sheet keeps working and the editor shows the intent.
			entry.Keyword.List = []string{"{{self}}"}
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
	if spec.Match == nil {
		spec.Match = &lorebooks.MatchSpec{}
	}
	if spec.Match.Keyword == nil {
		spec.Match.Keyword = &lorebooks.Keyword{}
	}
	_, err := spec.Normalize(name)
	return err
}

// NormalizeEntry fills the documented defaults for one prose block and
// validates its trigger fields against the shared lorebook contract. It is
// the one contract for library sheets and universe character cards, so an
// authored card renders exactly like an imported one.
func NormalizeEntry(entry *Entry, kind EntryKind, display string) error {
	normalizeSheetEntry(entry, int(kind), display)
	label := "description"
	if kind == EntryNotes {
		label = "notes"
	}
	subject := strings.TrimSpace(display + " " + label)
	if err := validateSheetEntry(*entry, subject); err != nil {
		return fmt.Errorf("%w: %s: %v", apperr.ErrValidation, label, err)
	}
	return nil
}

// NormalizeEntries validates and canonicalizes an optional extra-lore map:
// trimmed keys, a keyword block, a required description, and the shared
// trigger contract. Trimmed names re-key the map in place. It is the one
// contract for library sheets and universe character cards.
func NormalizeEntries(entries map[string]lorebooks.Spec) error {
	for name, spec := range entries {
		key := strings.TrimSpace(name)
		if key == "" {
			return fmt.Errorf("%w: character entry name is required", apperr.ErrValidation)
		}
		if spec.Match == nil {
			spec.Match = &lorebooks.MatchSpec{}
		}
		if spec.Match.Keyword == nil {
			spec.Match.Keyword = &lorebooks.Keyword{}
		}
		if strings.TrimSpace(spec.Description) == "" {
			return fmt.Errorf("%w: entry %q: description is required", apperr.ErrValidation, key)
		}
		if _, err := spec.Normalize(key); err != nil {
			return fmt.Errorf("%w: entry %q: %v", apperr.ErrValidation, key, err)
		}
		if key != name {
			delete(entries, name)
		}
		entries[key] = spec
	}
	return nil
}

// normalizeCharacter applies the description/notes defaults and validates
// the trigger/entry specs. Contents remain the single source of truth;
// stored trigger JSON never carries the description.
func normalizeCharacter(c *Character) error {
	if err := validate(*c); err != nil {
		return err
	}
	display := identity.DisplayName(c.Name)

	if err := NormalizeEntry(&c.Description, EntryDescription, display); err != nil {
		return err
	}
	if err := NormalizeEntry(&c.Notes, EntryNotes, display); err != nil {
		return err
	}
	if err := NormalizeEntries(c.Entries); err != nil {
		return err
	}
	images, err := imageasset.Normalize(c.Images)
	if err != nil {
		return fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	c.Images = images
	return nil
}

// ParseSheet parses one character-sheet JSON payload through the same
// normalization and validation contract as a save. JSONC comments/trailing
// commas are accepted, matching the template sync path.
func ParseSheet(raw []byte) (Character, error) {
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return Character{}, fmt.Errorf("character: parse sheet: %w", err)
	}
	var c Character
	if err := json.Unmarshal(expanded, &c); err != nil {
		return Character{}, fmt.Errorf("character: parse sheet: %w", err)
	}
	if err := normalizeCharacter(&c); err != nil {
		return Character{}, err
	}
	return c, nil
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
	// The gallery lives in the media index; the legacy JSON column is only
	// read until the one-time media migration clears it.
	images := ""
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
	if created, ok := identity.CreatedAt(c.Name); ok {
		c.Created = created.Format("2006-01-02")
	}
	return c, nil
}
