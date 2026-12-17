// Package character owns character sheet entities (description, notes, extra
// lore entries, personality/example text, persona flag, tags) in the
// character_sheet table. It is the sole writer of that table.
package character

import (
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// Entry is one prose block (description or notes): content plus the flat
// trigger shape passed to the W3 lore normalizer. W2 stores the typed shape
// and validates only its structural envelope until a hook is wired.
type Entry struct {
	Content          string          `json:"content"`
	Keywords         []string        `json:"keywords,omitempty"`
	Enabled          *bool           `json:"enabled,omitempty"`
	Transient        *bool           `json:"transient,omitempty"`
	Priority         *int            `json:"priority,omitempty"`
	IgnoreBudget     bool            `json:"ignore_budget,omitempty"`
	Scope            json.RawMessage `json:"scope,omitempty"`
	TurnType         string          `json:"turn_type,omitempty"`
	MatchTurns       *int            `json:"match_turns,omitempty"`
	MatchTokenWindow *int            `json:"match_token_window,omitempty"`
	OnTurnCount      *int            `json:"on_turn_count,omitempty"`
	Probability      *float64        `json:"probability,omitempty"`
}

// LoreEntry is one extra character-sheet lore entry (home G5).
type LoreEntry struct {
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
}

// SheetData is the validated card content stored in data_json.
type SheetData struct {
	Description Entry          `json:"description"`
	Notes       Entry          `json:"notes"`
	Entries     []LoreEntry    `json:"entries,omitempty"`
	Personality string         `json:"personality,omitempty"`
	Example     string         `json:"example,omitempty"`
	Config      map[string]any `json:"config,omitempty"`
}

// Sheet is a stored character sheet.
type Sheet struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	DisplayName string    `json:"display_name"`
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
	Name      string    `json:"name"`
	CreatedBy string    `json:"created_by,omitempty"`
	Version   string    `json:"version,omitempty"`
	Tags      []string  `json:"tags,omitempty"`
	Persona   bool      `json:"persona,omitempty"`
	Data      SheetData `json:"data"`
}

// PreparedSheet is a normalized and validated sheet import input.
type PreparedSheet struct {
	Input       SheetInput
	Display     string
	Fingerprint string
}

// LoreEntryView is the shared read view consumed by W3 lore resolution.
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

// Hooks are optional W3 semantic validators wired at integration. Nil hooks
// default to structural validation only (JSON object shape, non-blank keys).
type Hooks struct {
	// NormalizeLoreSpec validates/normalizes an extra lore entry spec.
	NormalizeLoreSpec func(key string, spec json.RawMessage) (json.RawMessage, error)
	// ValidateEntry validates a description/notes entry shape.
	ValidateEntry func(role string, entry Entry) error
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

func (h Hooks) validateEntry(role string, entry Entry) error {
	if h.ValidateEntry != nil {
		return h.ValidateEntry(role, entry)
	}
	if len(entry.Scope) > 0 && strings.TrimSpace(string(entry.Scope)) != "" {
		if err := requireJSONObject(entry.Scope); err != nil {
			return apperr.Validation("invalid sheet entry", role+".scope: "+err.Error())
		}
	}
	return nil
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
