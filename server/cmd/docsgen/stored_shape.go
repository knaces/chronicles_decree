package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"sort"
	"strings"
)

// storedShape is the part of defaults.json that says which stored profile
// settings the server reads, and from which profile version on.
type storedShape struct {
	DataFrom int64          `json:"profile_data_from"`
	Schema   map[string]any `json:"profile_schema"`
}

// checkStoredShape refuses to replace the committed defaults.json at oldPath
// when the new one no longer reads settings the old one stored. A profile
// stores every shipped setting, so removing or narrowing one makes the settings
// of all older profiles invalid unless older data is refused.
func checkStoredShape(oldPath string, next []byte) error {
	previous, err := os.ReadFile(oldPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("docsgen: %w", err)
	}
	var was, is storedShape
	if err := json.Unmarshal(previous, &was); err != nil {
		return fmt.Errorf("docsgen: read %s: %w", oldPath, err)
	}
	if err := json.Unmarshal(next, &is); err != nil {
		return fmt.Errorf("docsgen: read new defaults.json: %w", err)
	}
	if is.DataFrom > was.DataFrom {
		return nil
	}
	if lost := unreadable(was.Schema, is.Schema, ""); len(lost) > 0 {
		return fmt.Errorf("docsgen: stored profile settings are no longer valid:\n  %s\n"+
			"add a profile migration and raise oldestReadable[Profile] to it in server/internal/storage/schema.go, so older data is refused",
			strings.Join(lost, "\n  "))
	}
	return nil
}

// unreadable lists what schema was accepts and schema is does not.
func unreadable(was, is map[string]any, path string) []string {
	at := func(problem string) []string {
		if path == "" {
			return []string{problem}
		}
		return []string{path + ": " + problem}
	}
	if is == nil {
		return at("removed")
	}
	if !reflect.DeepEqual(was["type"], is["type"]) {
		return at(fmt.Sprintf("type %v became %v", was["type"], is["type"]))
	}
	var out []string
	oldProps, _ := was["properties"].(map[string]any)
	newProps, _ := is["properties"].(map[string]any)
	names := make([]string, 0, len(oldProps))
	for name := range oldProps {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		oldChild, _ := oldProps[name].(map[string]any)
		newChild, ok := newProps[name].(map[string]any)
		if !ok && is["additionalProperties"] == true {
			continue
		}
		out = append(out, unreadable(oldChild, newChild, joinDotted(path, name))...)
	}
	if was["additionalProperties"] == true && is["additionalProperties"] != true {
		out = append(out, at("takes only named settings now")...)
	}
	if oldItems, ok := was["items"].(map[string]any); ok {
		newItems, _ := is["items"].(map[string]any)
		out = append(out, unreadable(oldItems, newItems, path+"[]")...)
	}
	if allowed, ok := is["enum"].([]any); ok {
		old, limited := was["enum"].([]any)
		if !limited {
			out = append(out, at("takes only listed values now")...)
		}
		for _, value := range old {
			if !containsValue(allowed, value) {
				out = append(out, at(fmt.Sprintf("value %v removed", value))...)
			}
		}
	}
	for _, bound := range []struct {
		key   string
		lower bool
	}{{"minimum", true}, {"exclusiveMinimum", true}, {"maximum", false}} {
		limit, ok := is[bound.key].(float64)
		if !ok {
			continue
		}
		old, had := was[bound.key].(float64)
		if !had || (bound.lower && limit > old) || (!bound.lower && limit < old) {
			out = append(out, at(fmt.Sprintf("%s is %v now", bound.key, limit))...)
		}
	}
	return out
}

func containsValue(list []any, want any) bool {
	for _, value := range list {
		if reflect.DeepEqual(value, want) {
			return true
		}
	}
	return false
}
