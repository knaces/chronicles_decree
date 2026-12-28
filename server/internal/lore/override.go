package lore

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Changes are the fields of a stored entry that one chat has its own values for,
// as a JSON merge patch: null takes a field out, so its default counts, an object
// changes only the fields it names, and a list replaces the whole list.
type Changes map[string]any

// Validate checks the names and types of the changed fields. Whether an entry is
// on is a switch of the chat, so `enabled` has no place here.
func (c Changes) Validate() error {
	if _, ok := c["enabled"]; ok {
		return errors.New("enabled is a switch, not a change")
	}
	if text, ok := c["description"]; ok {
		if s, _ := text.(string); strings.TrimSpace(s) == "" {
			return errors.New("description must be text")
		}
	}
	raw, err := json.Marshal(c)
	if err != nil {
		return err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	var spec Spec
	return dec.Decode(&spec)
}

// Change applies the chat's own values to a stored entry spec.
func Change(raw json.RawMessage, changes Changes) (Spec, error) {
	base := map[string]any{}
	if err := json.Unmarshal(raw, &base); err != nil {
		return Spec{}, fmt.Errorf("lore entry: %w", err)
	}
	merged, err := json.Marshal(mergePatch(base, changes))
	if err != nil {
		return Spec{}, err
	}
	var spec Spec
	err = json.Unmarshal(merged, &spec)
	return spec, err
}

func mergePatch(base, patch map[string]any) map[string]any {
	out := make(map[string]any, len(base)+len(patch))
	for key, value := range base {
		out[key] = value
	}
	for key, value := range patch {
		switch value := value.(type) {
		case nil:
			delete(out, key)
		case map[string]any:
			inner, _ := out[key].(map[string]any)
			out[key] = mergePatch(inner, value)
		default:
			out[key] = value
		}
	}
	return out
}
