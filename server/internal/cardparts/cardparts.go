// Package cardparts holds the parts that universe cards and character sheets
// share: instruction sets, regex rules and extension definitions. It owns their
// stored shape and structural validation; what the parts mean belongs to the
// packages behind Hooks.
package cardparts

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// InstructionSet is one toggleable instruction set.
type InstructionSet struct {
	Name          string   `json:"name"`
	Note          string   `json:"note,omitempty"`
	Instructions  string   `json:"instructions"`
	DefaultToggle bool     `json:"default_toggle,omitempty"`
	Required      bool     `json:"required,omitempty"`
	Scope         []string `json:"scope,omitempty"`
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

// Raws returns the definition envelopes in order.
func Raws(defs []ExtensionDefinition) []json.RawMessage {
	out := make([]json.RawMessage, 0, len(defs))
	for _, def := range defs {
		raw := bytes.TrimSpace(def.Raw)
		if len(raw) == 0 {
			encoded, err := json.Marshal(def)
			if err != nil {
				continue
			}
			raw = encoded
		}
		out = append(out, append(json.RawMessage(nil), raw...))
	}
	return out
}

// Hooks are the semantic validators wired at integration. A nil hook leaves
// structural validation only.
type Hooks struct {
	NormalizeScope     func([]string) ([]string, error)
	ValidateRegex      func(json.RawMessage) error
	ValidateExtensions func([]json.RawMessage) error
}

// Instructions checks and normalizes one list of sets. A name in seen is taken;
// new names are added to it.
func (h Hooks) Instructions(sets []InstructionSet, field string, seen map[string]bool) error {
	for i := range sets {
		set := &sets[i]
		set.Name = strings.TrimSpace(set.Name)
		if set.Name == "" {
			return apperr.Validation("instruction set name is required", fmt.Sprintf("data.%s[%d].name", field, i))
		}
		if seen[set.Name] {
			return apperr.Validation("duplicate card section name", set.Name)
		}
		seen[set.Name] = true
		if strings.TrimSpace(set.Instructions) == "" {
			return apperr.Validation("instruction text is required", fmt.Sprintf("data.%s[%d].instructions", field, i))
		}
		if h.NormalizeScope == nil {
			continue
		}
		scope, err := h.NormalizeScope(set.Scope)
		if err != nil {
			return err
		}
		set.Scope = scope
	}
	return nil
}

// Regex checks a card's rule set; absent and null are no rules.
func (h Hooks) Regex(raw json.RawMessage) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || string(trimmed) == "null" {
		return nil
	}
	if h.ValidateRegex != nil {
		return h.ValidateRegex(raw)
	}
	var object map[string]any
	if err := json.Unmarshal(trimmed, &object); err != nil {
		return apperr.Validation("invalid JSON", "regex: value must be a JSON object")
	}
	return nil
}

// Extensions checks the definitions and fills in their UIDs.
func (h Hooks) Extensions(defs []ExtensionDefinition) error {
	if len(defs) == 0 {
		return nil
	}
	if h.ValidateExtensions != nil {
		if err := h.ValidateExtensions(Raws(defs)); err != nil {
			return err
		}
	}
	seen := map[string]bool{}
	for i := range defs {
		def := &defs[i]
		if def.UID == "" && len(bytes.TrimSpace(def.Raw)) > 0 {
			var parsed ExtensionDefinition
			if json.Unmarshal(def.Raw, &parsed) == nil {
				def.UID = parsed.UID
			}
		}
		def.UID = strings.TrimSpace(def.UID)
		if def.UID == "" {
			return apperr.Validation("extension definition ext_uid is required", fmt.Sprintf("data.extensions[%d].ext_uid", i))
		}
		if seen[def.UID] {
			return apperr.Validation("duplicate extension definition ext_uid", def.UID)
		}
		seen[def.UID] = true
	}
	return nil
}
