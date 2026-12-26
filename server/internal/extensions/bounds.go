package extensions

import (
	"encoding/json"
	"fmt"
	"slices"

	"chronicles-decree/server/internal/library"
)

// A number field can have a min and a max. A bound is a number, or the name of
// another field of the entry, so a chat can raise or lower it like any value.

func validateBounds(fields []Field, path string) error {
	for i, field := range fields {
		for key, raw := range map[string]json.RawMessage{"min": field.Min, "max": field.Max} {
			if raw == nil {
				continue
			}
			at := fmt.Sprintf("%s[%d].%s", path, i, key)
			if field.Type != "" && field.Type != "number" && field.Type != "integer" {
				return displayError(at, "only a number has bounds")
			}
			bound, err := library.DecodeStrictJSONValue(raw)
			if err != nil {
				return displayError(at, "%s", library.ErrorText(err))
			}
			switch bound := bound.(type) {
			case json.Number:
			case string:
				if bound == field.Name || !slices.ContainsFunc(fields, func(f Field) bool { return f.Name == bound }) {
					return displayError(at, "%q does not name another declared field", bound)
				}
			default:
				return displayError(at, "must be a number or a field name")
			}
		}
	}
	return nil
}

// withDefaults gives an entry the declared defaults of the fields it lacks.
func (ns *Namespace) withDefaults(value any) any {
	object, ok := value.(map[string]any)
	if value != nil && !ok {
		return value
	}
	for _, field := range ns.Fields {
		if _, held := object[field.Name]; held || field.Default == nil {
			continue
		}
		start, err := library.DecodeStrictJSONValue(field.Default)
		if err != nil {
			continue // checked with the definition
		}
		if object == nil {
			object = map[string]any{}
		}
		object[field.Name] = start
	}
	if object == nil {
		return nil
	}
	return object
}

// clamp keeps the entry's numbers within their bounds.
func (ns *Namespace) clamp(value any) {
	object, ok := value.(map[string]any)
	if !ok {
		return
	}
	bound := func(raw json.RawMessage) (json.Number, float64, bool) {
		limit, err := library.DecodeStrictJSONValue(raw)
		if name, ok := limit.(string); ok && err == nil {
			if limit, ok = object[name]; !ok {
				i := slices.IndexFunc(ns.Fields, func(f Field) bool { return f.Name == name })
				if i < 0 || ns.Fields[i].Default == nil {
					return "", 0, false
				}
				limit, err = library.DecodeStrictJSONValue(ns.Fields[i].Default)
			}
		}
		number, ok := limit.(json.Number)
		if err != nil || !ok {
			return "", 0, false
		}
		size, err := number.Float64()
		return number, size, err == nil
	}
	for _, field := range ns.Fields {
		for _, side := range []struct {
			raw  json.RawMessage
			sign float64
		}{{field.Max, 1}, {field.Min, -1}} {
			number, ok := object[field.Name].(json.Number)
			if !ok || side.raw == nil {
				continue
			}
			size, err := number.Float64()
			if limit, limitSize, ok := bound(side.raw); ok && err == nil && (size-limitSize)*side.sign > 0 {
				object[field.Name] = limit
			}
		}
	}
}
