// Package character owns character sheet entities (description, notes, extra
// lore entries, personality/example text, persona flag, tags) in the
// character_sheet table. It is the sole writer of that table.
package character

import (
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cardparts"
	"chronicles-decree/server/internal/lore"
)

// Entry is one character sheet insertion block (description or notes). It
// shares the lore.Spec shape and is validated through the lore variant
// defaults: description is enabled/every-turn/chat+active-party; notes are
// transient/fuzzy {{self}}/chat-only.
type Entry struct {
	lore.Spec
}

// NormalizeEntry validates a description or notes block through the shared
// lore insertion variant defaults and returns the canonical stored block.
func NormalizeEntry(role string, entry Entry) (Entry, error) {
	variant := lore.VariantCharacterDescription
	if role == "notes" {
		variant = lore.VariantCharacterNotes
	}
	canonical, _, err := lore.NormalizeVariant(variant, role, entry.Spec)
	if err != nil {
		return Entry{}, err
	}
	return Entry{Spec: canonical}, nil
}

// LoreEntry is one extra character-sheet lore entry (home G5).
type LoreEntry struct {
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
}

// SheetData is the validated card content stored in data_json.
type SheetData struct {
	// Note is a one-line label for people; it never reaches a prompt.
	Note        string      `json:"note,omitempty"`
	Description Entry       `json:"description"`
	Notes       Entry       `json:"notes"`
	Entries     []LoreEntry `json:"entries,omitempty"`
	// Appearance is what a picture of the character shows. Like Personality and
	// Example it is no lore entry: scroll.CharacterSheet says which calls get it.
	Appearance  string `json:"appearance,omitempty"`
	Personality string `json:"personality,omitempty"`
	Example     string `json:"example,omitempty"`
	// Voice names the speech provider's voice for this character.
	Voice string `json:"voice,omitempty"`
	// The parts a universe card has too (server/docs/character-parts.md).
	Instructions     []cardparts.InstructionSet      `json:"instructions,omitempty"`
	PostInstructions []cardparts.InstructionSet      `json:"post_instructions,omitempty"`
	Regex            json.RawMessage                 `json:"regex,omitempty"`
	Extensions       []cardparts.ExtensionDefinition `json:"extensions,omitempty"`
}

// Sheet is a stored character sheet.
type Sheet struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	DisplayName string    `json:"display_name"`
	CreatedDate string    `json:"created_date"`
	CreatedBy   string    `json:"created_by"`
	Version     string    `json:"version"`
	Tags        []string  `json:"tags"`
	Persona     bool      `json:"persona"`
	Data        SheetData `json:"data"`
	Fingerprint string    `json:"fingerprint"`
	CreatedAt   int64     `json:"created_at"`
	UpdatedAt   int64     `json:"updated_at"`
	Revision    int64     `json:"revision"`
}

// SheetInput is the create/update/import/export surface for a sheet.
type SheetInput struct {
	Name        string    `json:"name"`
	CreatedDate string    `json:"created_date,omitempty"`
	CreatedBy   string    `json:"created_by,omitempty"`
	Version     string    `json:"version,omitempty"`
	Tags        []string  `json:"tags,omitempty"`
	Persona     bool      `json:"persona,omitempty"`
	Data        SheetData `json:"data"`
}

// PreparedSheet is a normalized and validated sheet import input.
type PreparedSheet struct {
	Input       SheetInput
	Display     string
	Fingerprint string
}

// LoreEntryView is the shared read view consumed by lore resolution.
type LoreEntryView struct {
	ID       int64           `json:"id"`
	Home     string          `json:"home"`
	BookID   string          `json:"book_id"`
	BookName string          `json:"book_name"`
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
}

// Home is the lore group home for character sheets (G5).
const Home = "character"

// Hooks are optional semantic validators wired at integration. Nil hooks
// default to structural validation only (JSON object shape, non-blank keys).
type Hooks struct {
	cardparts.Hooks
	// NormalizeLoreSpec validates/normalizes an extra lore entry spec.
	NormalizeLoreSpec func(key string, spec json.RawMessage) (json.RawMessage, error)
}

func (h Hooks) normalizeLoreSpec(key string, spec json.RawMessage) (json.RawMessage, error) {
	if h.NormalizeLoreSpec != nil {
		return h.NormalizeLoreSpec(key, spec)
	}
	if err := requireJSONObject(spec); err != nil {
		return nil, apperr.Validation("invalid lore entry spec", key+": "+err.Error())
	}
	return append(json.RawMessage(nil), spec...), nil
}

func requireJSONObject(raw json.RawMessage) error {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return apperr.Validation("invalid JSON", "value is required")
	}
	if trimmed[0] != '{' {
		return apperr.Validation("invalid JSON", "value must be a JSON object")
	}
	var v map[string]any
	if err := json.Unmarshal(raw, &v); err != nil {
		return apperr.Validation("invalid JSON", err.Error())
	}
	return nil
}
