package defaults

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"sync"
)

// Strict validation for shipped defaults files.
//
// Every shipped file is a partial Defaults document. Unknown keys would be
// silently dropped by the merge, so a typo in an operator-visible file would
// look like "the setting does nothing". checkDocument reports the file and the
// dotted key instead; type mismatches are reported by decoding the file into
// Defaults once. Profile/chat overrides are decoded leniently elsewhere and
// never go through this path.

var fieldCache sync.Map // reflect.Type -> map[string]reflect.StructField

func jsonFields(t reflect.Type) map[string]reflect.StructField {
	if cached, ok := fieldCache.Load(t); ok {
		return cached.(map[string]reflect.StructField)
	}
	fields := make(map[string]reflect.StructField, t.NumField())
	for i := 0; i < t.NumField(); i++ {
		field := t.Field(i)
		if field.PkgPath != "" { // unexported
			continue
		}
		name := strings.Split(field.Tag.Get("json"), ",")[0]
		if name == "-" {
			continue
		}
		if name == "" {
			name = field.Name
		}
		fields[name] = field
	}
	fieldCache.Store(t, fields)
	return fields
}

// checkDocument validates one partial defaults file against the Defaults
// schema and reports the source file plus the dotted key on failure.
func checkDocument(source string, doc map[string]any) error {
	if err := checkKeys(source, "", doc, reflect.TypeOf(Defaults{})); err != nil {
		return err
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		return fmt.Errorf("%s: %w", source, err)
	}
	var probe Defaults
	if err := json.Unmarshal(raw, &probe); err != nil {
		return fmt.Errorf("%s: %w", source, err)
	}
	return nil
}

// checkKeys walks a decoded document against the struct schema. Only object
// keys are checked; value types are left to the decode probe above.
func checkKeys(source, path string, value any, typ reflect.Type) error {
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	switch typ.Kind() {
	case reflect.Struct:
		object, ok := value.(map[string]any)
		if !ok {
			return nil
		}
		for key, child := range object {
			field, ok := jsonFields(typ)[key]
			if !ok {
				return fmt.Errorf("%s: unknown key %q", source, joinPath(path, key))
			}
			if err := checkKeys(source, joinPath(path, key), child, field.Type); err != nil {
				return err
			}
		}
	case reflect.Slice:
		list, ok := value.([]any)
		if !ok {
			return nil
		}
		elem := typ.Elem()
		for elem.Kind() == reflect.Pointer {
			elem = elem.Elem()
		}
		if elem.Kind() != reflect.Struct {
			return nil
		}
		for i, child := range list {
			if err := checkKeys(source, fmt.Sprintf("%s[%d]", path, i), child, elem); err != nil {
				return err
			}
		}
	}
	return nil
}

// checkConfigOnly rejects defines groups in a deployment override file. The
// contract is one-way: a deployment tunes runtime settings, never prompt text.
func checkConfigOnly(source string, doc map[string]any) error {
	for key, value := range doc {
		switch key {
		case "app", "connection":
			// All app.* and connection.* values are runtime configuration.
		case "user":
			object, ok := value.(map[string]any)
			if !ok {
				continue // the decode probe reports the type mismatch
			}
			for sub := range object {
				if sub != "scroll" {
					return fmt.Errorf(
						"%s: %q is a defines group; an override may only set app.*, connection.*, and user.scroll.*",
						source, "user."+sub)
				}
			}
		}
	}
	return nil
}

// noteSources records the file that last set each config path. Scalars and
// groups both get a label, so a field resolves to its own file and a group
// resolves to the deepest contributing file. The map rides on
// Defaults.Sources for GET /defaults.
func noteSources(sources map[string]string, doc map[string]any, label, prefix string) {
	for key, value := range doc {
		path := joinPath(prefix, key)
		sources[path] = label
		if object, ok := value.(map[string]any); ok {
			noteSources(sources, object, label, path)
		}
	}
}

func joinPath(prefix, key string) string {
	if prefix == "" {
		return key
	}
	return prefix + "." + key
}
