// Package universe owns universe cards (instructions, post instructions,
// scenarios/greetings, embedded lorebook, card regex, bundled characters, extension
// definitions, tags) in the universe table. It is the sole writer of that
// table and never stores promptbook references.
package universe

import (
	"bytes"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/lore"
)

// LoreEntry is one embedded universe lore entry (home G2).
type LoreEntry struct {
	Key      string          `json:"key"`
	Position int             `json:"position"`
	Spec     json.RawMessage `json:"spec"`
}

// InstructionSet is one toggleable instruction set.
type InstructionSet struct {
	Name          string   `json:"name"`
	Note          string   `json:"note,omitempty"`
	Instructions  string   `json:"instructions"`
	DefaultToggle bool     `json:"default_toggle,omitempty"`
	Required      bool     `json:"required,omitempty"`
	Scope         []string `json:"scope,omitempty"`
}

// Scenario is a selectable adjustment with its own greetings. Scenarios are
// overlays selected in a chat and expose no surface scope; stored legacy scope
// values are ignored cleanly on decode.
type Scenario struct {
	Name            string   `json:"name"`
	Note            string   `json:"note,omitempty"`
	Instruction     string   `json:"instruction,omitempty"`
	PostInstruction string   `json:"post_instruction,omitempty"`
	ImageStyle      string   `json:"image_style,omitempty"`
	Greetings       []string `json:"greetings,omitempty"`
}

// Character is one character bundled with the card: a library character card
// plus the key that names it inside the universe. A chat only uses it after it
// is copied into the library and joins the party there.
type Character struct {
	Key string `json:"key"`
	character.SheetInput
}

// CharacterMediaID is the gallery owner id of one bundled character. Its
// pictures belong to the universe, so they are deleted with it.
func CharacterMediaID(cardID, key string) string { return cardID + "." + key }

// SplitMediaID separates a universe gallery owner id into the card id and the
// bundled character key, which is empty for the gallery of the card itself.
func SplitMediaID(id string) (cardID, key string) {
	cardID, key, _ = strings.Cut(id, ".")
	return cardID, key
}

// ExtensionDefinition is a declarative card extension definition. Its fields
// beyond ext_uid are owned by the extension store and preserved as raw JSON.
type ExtensionDefinition struct {
	UID string
	Raw json.RawMessage
}

// UnmarshalJSON preserves the definition envelope. Malformed non-object values
// are kept raw with an empty UID so stored cards still decode and readers skip
// them; card writes reject them during validation.
func (e *ExtensionDefinition) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	e.UID = ""
	e.Raw = append(json.RawMessage(nil), trimmed...)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return apperr.Validation("invalid extension definition", err.Error())
	}
	if raw, ok := fields["ext_uid"]; ok {
		var uid string
		if err := json.Unmarshal(raw, &uid); err == nil {
			e.UID = strings.TrimSpace(uid)
		}
	}
	return nil
}

// MarshalJSON emits the preserved definition object.
func (e ExtensionDefinition) MarshalJSON() ([]byte, error) {
	if len(bytes.TrimSpace(e.Raw)) > 0 {
		return bytes.TrimSpace(e.Raw), nil
	}
	return json.Marshal(map[string]any{"ext_uid": e.UID})
}

// CardData is the validated card content stored in data_json.
type CardData struct {
	Note string `json:"note,omitempty"`
	// WorldTurn replaces the profile's instruction for a turn the universe
	// takes in a party chat.
	WorldTurn        string                `json:"world_turn,omitempty"`
	Example          string                `json:"example,omitempty"`
	Instructions     []InstructionSet      `json:"instructions,omitempty"`
	PostInstructions []InstructionSet      `json:"post_instructions,omitempty"`
	Scenarios        []Scenario            `json:"scenarios,omitempty"`
	Lorebook         []LoreEntry           `json:"lorebook,omitempty"`
	Regex            json.RawMessage       `json:"regex,omitempty"`
	Characters       []Character           `json:"characters,omitempty"`
	Extensions       []ExtensionDefinition `json:"extensions,omitempty"`
	// Voice names the speech provider's voice for the card's own replies.
	Voice string `json:"voice,omitempty"`
	// What a new chat starts with. The chat keeps its own choice, so a change
	// here only reaches later chats.
	LorebookDefaultOff  bool `json:"lorebook_default_off,omitempty"`
	CharactersDefaultOn bool `json:"characters_default_on,omitempty"`
}

// Character returns the bundled character with the given key.
func (d CardData) Character(key string) (Character, bool) {
	for _, row := range d.Characters {
		if row.Key == key {
			return row, true
		}
	}
	return Character{}, false
}

// ExtensionRaws returns the declared extension definition envelopes in card
// order, using raw bytes when present and otherwise marshaling the envelope.
func (d CardData) ExtensionRaws() []json.RawMessage {
	out := make([]json.RawMessage, 0, len(d.Extensions))
	for i := range d.Extensions {
		raw := d.Extensions[i].Raw
		if len(bytes.TrimSpace(raw)) == 0 {
			if encoded, err := json.Marshal(d.Extensions[i]); err == nil {
				raw = encoded
			}
		}
		out = append(out, append(json.RawMessage(nil), bytes.TrimSpace(raw)...))
	}
	return out
}

// Card is a stored universe card.
type Card struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	DisplayName string   `json:"display_name"`
	CreatedDate string   `json:"created_date"`
	CreatedBy   string   `json:"created_by"`
	Version     string   `json:"version"`
	Tags        []string `json:"tags"`
	Data        CardData `json:"data"`
	Fingerprint string   `json:"fingerprint"`
	CreatedAt   int64    `json:"created_at"`
	UpdatedAt   int64    `json:"updated_at"`
	Revision    int64    `json:"revision"`
	// LorebookSize is filled where a card is shown, never stored or compared.
	LorebookSize *lore.BookSize `json:"lorebook_size,omitempty"`
}

// CardInput is the create/update/import/export surface for a universe card.
type CardInput struct {
	Name        string   `json:"name"`
	CreatedDate string   `json:"created_date,omitempty"`
	CreatedBy   string   `json:"created_by,omitempty"`
	Version     string   `json:"version,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	Data        CardData `json:"data"`
}

// PreparedCard is a normalized and validated card import input.
type PreparedCard struct {
	Input       CardInput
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

// Home is the lore group home for universe cards (G2).
const Home = "universe"

// Hooks are optional semantic validators wired at integration. Nil hooks
// default to structural validation only (JSON object shape, non-blank names).
type Hooks struct {
	NormalizeScope     func([]string) ([]string, error)
	ValidateRegex      func(json.RawMessage) error
	NormalizeLoreSpec  func(key string, spec json.RawMessage) (json.RawMessage, error)
	ValidateExtensions func([]json.RawMessage) error
}

func (h Hooks) validateExtensions(raws []json.RawMessage) error {
	if h.ValidateExtensions != nil {
		return h.ValidateExtensions(raws)
	}
	return nil
}

func (h Hooks) normalizeScope(raw []string) ([]string, error) {
	if h.NormalizeScope != nil {
		return h.NormalizeScope(raw)
	}
	out := make([]string, len(raw))
	copy(out, raw)
	return out, nil
}

func (h Hooks) validateRegex(raw json.RawMessage) error {
	if len(bytes.TrimSpace(raw)) == 0 || string(bytes.TrimSpace(raw)) == "null" {
		return nil
	}
	if h.ValidateRegex != nil {
		return h.ValidateRegex(raw)
	}
	return requireJSONObject(raw, "regex")
}

func (h Hooks) normalizeLoreSpec(key string, spec json.RawMessage) (json.RawMessage, error) {
	if h.NormalizeLoreSpec != nil {
		return h.NormalizeLoreSpec(key, spec)
	}
	if err := requireJSONObject(spec, key); err != nil {
		return nil, err
	}
	return append(json.RawMessage(nil), spec...), nil
}

func requireJSONObject(raw json.RawMessage, field string) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return apperr.Validation("invalid JSON", field+": value is required")
	}
	if trimmed[0] != '{' {
		return apperr.Validation("invalid JSON", field+": value must be a JSON object")
	}
	var v map[string]any
	if err := json.Unmarshal(trimmed, &v); err != nil {
		return apperr.Validation("invalid JSON", field+": "+err.Error())
	}
	return nil
}
