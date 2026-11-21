package main

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"reflect"
	"sort"
	"strings"

	"chronicles-decree/server/src/defaults"
)

// defaultValueLimit caps the value column; shipped prompt text can be long and
// the files remain its canonical home.
const defaultValueLimit = 110

type defaultRow struct {
	key    string
	typ    string
	source string
	value  string
}

// buildDefaultsDoc renders the shipped key reference. It reads the repository
// defaults/ through the real loader, so the reference (keys, types, sources,
// effective values) cannot drift from the files.
func buildDefaultsDoc(root string) (string, error) {
	loaded, err := defaults.LoadWithOverride(filepath.Join(root, "defaults"), "")
	if err != nil {
		return "", fmt.Errorf("defaults: %w", err)
	}
	raw, err := json.Marshal(loaded)
	if err != nil {
		return "", fmt.Errorf("defaults: %w", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return "", fmt.Errorf("defaults: %w", err)
	}
	delete(doc, "sources") // loader metadata, described in the intro
	var rows []defaultRow
	flattenDefaults("", doc, reflect.TypeOf(defaults.Defaults{}), loaded.Sources, &rows)
	sort.Slice(rows, func(i, j int) bool { return rows[i].key < rows[j].key })

	var b strings.Builder
	b.WriteString("## Shipped defaults\n\n")
	b.WriteString("Source: `defaults/defines/*.json` and `defaults/configs/*.json`.\n")
	b.WriteString("**defines** is prompt/formatted text (changing it changes model behavior); ")
	b.WriteString("**configs** is runtime settings. Shipped files are strict: an unknown key fails ")
	b.WriteString("startup with the file and dotted key. A deployment may layer runtime settings from ")
	b.WriteString("`<data>/defaults/configs/*.json` after the shipped configs, but only `app.*` and ")
	b.WriteString("`user.scroll.*` (defines are never overridden there). `GET /defaults` carries the ")
	b.WriteString("same `sources` map. Values are the effective shipped defaults, one line each.\n\n")
	b.WriteString("| Key | Type | Source | Value |\n|---|---|---|---|\n")
	for _, row := range rows {
		fmt.Fprintf(&b, "| `%s` | `%s` | `%s` | %s |\n", row.key, row.typ, row.source, row.value)
	}
	return b.String(), nil
}

// flattenDefaults walks the effective document alongside the schema so the type
// column reports the declared Go type rather than the JSON kind.
func flattenDefaults(prefix string, value any, typ reflect.Type, sources map[string]string, out *[]defaultRow) {
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	object, objectOK := value.(map[string]any)
	if typ.Kind() == reflect.Struct && objectOK {
		fields := map[string]reflect.StructField{}
		for i := 0; i < typ.NumField(); i++ {
			field := typ.Field(i)
			if field.PkgPath != "" {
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
		keys := make([]string, 0, len(object))
		for key := range object {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			field, ok := fields[key]
			if !ok {
				continue
			}
			flattenDefaults(joinKey(prefix, key), object[key], field.Type, sources, out)
		}
		return
	}
	*out = append(*out, defaultRow{
		key:    prefix,
		typ:    typeName(typ),
		source: defaultsSource(sources, prefix),
		value:  formatDefaultValue(value),
	})
}

func joinKey(prefix, key string) string {
	if prefix == "" {
		return key
	}
	return prefix + "." + key
}

func typeName(typ reflect.Type) string {
	for typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	switch typ.Kind() {
	case reflect.String:
		return "string"
	case reflect.Bool:
		return "bool"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return "int"
	case reflect.Float32, reflect.Float64:
		return "float"
	case reflect.Slice:
		return "[]" + typeName(typ.Elem())
	case reflect.Struct, reflect.Map:
		return "object"
	default:
		return typ.Kind().String()
	}
}

// defaultsSource finds the deepest group whose last writer is known.
func defaultsSource(sources map[string]string, key string) string {
	for candidate := key; candidate != ""; {
		if source, ok := sources[candidate]; ok {
			return source
		}
		index := strings.LastIndex(candidate, ".")
		if index < 0 {
			break
		}
		candidate = candidate[:index]
	}
	return "built-in fallback"
}

// formatDefaultValue renders one compact, table-safe line.
func formatDefaultValue(value any) string {
	var text string
	switch typed := value.(type) {
	case string:
		text = strings.Join(strings.Fields(typed), " ")
	case nil:
		text = ""
	default:
		raw, err := json.Marshal(value)
		if err != nil {
			text = fmt.Sprint(value)
		} else {
			text = string(raw)
		}
	}
	if text == "" {
		return "*(empty)*"
	}
	if len(text) > defaultValueLimit {
		text = strings.TrimSpace(text[:defaultValueLimit]) + "…"
	}
	text = strings.ReplaceAll(text, "|", "\\|")
	return text
}
