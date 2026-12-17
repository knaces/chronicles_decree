package defaults

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/jsonschema"
)

// Schema is a node of the strict catalog schema dialect. Allowed keywords are
// type, properties, additionalProperties, items, enum, minimum, maximum,
// exclusiveMinimum, and optional.
type Schema struct {
	Type                 string
	Properties           map[string]Schema
	AdditionalProperties bool
	Items                *Schema
	Enum                 []any
	Minimum              *float64
	Maximum              *float64
	ExclusiveMinimum     *float64
	Optional             bool
}

func (s Schema) MarshalJSON() ([]byte, error) {
	obj := map[string]any{"type": s.Type}
	if s.Type == "object" {
		props := s.Properties
		if props == nil {
			props = map[string]Schema{}
		}
		obj["properties"] = props
		obj["additionalProperties"] = s.AdditionalProperties
	}
	if s.Items != nil {
		obj["items"] = s.Items
	}
	if s.Enum != nil {
		obj["enum"] = s.Enum
	}
	if s.Minimum != nil {
		obj["minimum"] = *s.Minimum
	}
	if s.Maximum != nil {
		obj["maximum"] = *s.Maximum
	}
	if s.ExclusiveMinimum != nil {
		obj["exclusiveMinimum"] = *s.ExclusiveMinimum
	}
	if s.Optional {
		obj["optional"] = true
	}
	return json.Marshal(obj)
}

func parseSchema(raw any, path string) (Schema, error) {
	node, err := jsonschema.Parse(raw, path, jsonschema.CatalogDialect)
	if err != nil {
		return Schema{}, err
	}
	return schemaFromNode(node), nil
}

func schemaFromNode(n *jsonschema.Node) Schema {
	if n == nil {
		return Schema{}
	}
	s := Schema{
		Type:                 n.Type,
		AdditionalProperties: n.AdditionalProperties,
		Enum:                 n.Enum,
		Minimum:              n.Minimum,
		Maximum:              n.Maximum,
		ExclusiveMinimum:     n.ExclusiveMinimum,
		Optional:             n.Optional,
	}
	if n.Properties != nil {
		s.Properties = make(map[string]Schema, len(n.Properties))
		for k, child := range n.Properties {
			s.Properties[k] = schemaFromNode(child)
		}
	}
	if n.Items != nil {
		item := schemaFromNode(n.Items)
		s.Items = &item
	}
	return s
}

func nodeFromSchema(s Schema) *jsonschema.Node {
	n := &jsonschema.Node{
		Type:                 s.Type,
		AdditionalProperties: s.AdditionalProperties,
		Enum:                 s.Enum,
		Minimum:              s.Minimum,
		Maximum:              s.Maximum,
		ExclusiveMinimum:     s.ExclusiveMinimum,
		Optional:             s.Optional,
	}
	if s.Properties != nil {
		n.Properties = make(map[string]*jsonschema.Node, len(s.Properties))
		for k, child := range s.Properties {
			n.Properties[k] = nodeFromSchema(child)
		}
	}
	if s.Items != nil {
		n.Items = nodeFromSchema(*s.Items)
	}
	return n
}

// ValidateValue validates v strictly against the schema, reporting a dotted
// path in errors. All declared properties are required unless marked optional.
func (s Schema) ValidateValue(v any) error {
	return validateAt(s, v, "")
}

func validateAt(s Schema, v any, path string) error {
	if err := jsonschema.ValidateFirstAt(nodeFromSchema(s), v, path); err != nil {
		return err
	}
	return nil
}

// ValidatePatch validates a sparse patch and clear list against the schema.
//
// Patch keys may be dotted or nested objects; conflicting, duplicate, or
// unknown paths fail. A nil patch value means deletion and is always allowed
// for a declared path. Object values are validated leaf-by-leaf as partial
// patches; arrays and scalars are validated as complete replacements. Clear
// paths must exist in the schema.
func (s Schema) ValidatePatch(patch map[string]any, clear []string) error {
	if err := s.ValidatePatchKeys(patch); err != nil {
		return err
	}
	return s.validateClear(clear)
}

// ValidatePatchKeys validates only the sparse patch map (dotted or nested
// object keys, leaf types, unknown keys) without validating a clear list.
func (s Schema) ValidatePatchKeys(patch map[string]any) error {
	expanded, err := expandPatchKeys(patch)
	if err != nil {
		return err
	}
	return validatePatchAt(s, expanded, "")
}

// ValidateClearPath reports whether a dotted clear path names a schema path.
func (s Schema) ValidateClearPath(path string) error {
	return s.validateClear([]string{path})
}

func validatePatchAt(s Schema, v any, path string) error {
	if v == nil {
		return nil
	}
	if s.Type != "object" {
		if err := jsonschema.ValidateFirstAt(nodeFromSchema(s), v, path); err != nil {
			return err
		}
		return nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return pathError(path, fmt.Sprintf("expected object, got %s", jsonschema.TypeName(v)))
	}
	for _, k := range sortedKeys(m) {
		p := joinPath(path, k)
		child, ok := s.Properties[k]
		if !ok {
			return pathError(p, "unknown property")
		}
		if err := validatePatchAt(child, m[k], p); err != nil {
			return err
		}
	}
	return nil
}

func expandPatchKeys(patch map[string]any) (map[string]any, error) {
	out := map[string]any{}
	for _, rawKey := range sortedKeys(patch) {
		if rawKey == "" {
			return nil, fmt.Errorf("patch key: empty key")
		}
		parts := strings.Split(rawKey, ".")
		for _, part := range parts {
			if part == "" {
				return nil, fmt.Errorf("%s: invalid patch key: empty path segment", rawKey)
			}
		}
		val := patch[rawKey]
		if nested, ok := val.(map[string]any); ok {
			expandedNested, err := expandPatchKeys(nested)
			if err != nil {
				return nil, err
			}
			val = expandedNested
		}
		if err := insertExpandedKey(out, parts, val, rawKey); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func insertExpandedKey(dst map[string]any, parts []string, val any, rawKey string) error {
	cur := dst
	for i := 0; i < len(parts)-1; i++ {
		seg := parts[i]
		existing, ok := cur[seg]
		if !ok {
			next := map[string]any{}
			cur[seg] = next
			cur = next
			continue
		}
		existingMap, ok := existing.(map[string]any)
		if !ok {
			return fmt.Errorf("%s: conflicting patch key (conflicts with a leaf value)", rawKey)
		}
		cur = existingMap
	}
	last := parts[len(parts)-1]
	if _, exists := cur[last]; exists {
		return fmt.Errorf("%s: duplicate or conflicting patch key", rawKey)
	}
	cur[last] = val
	return nil
}

func (s Schema) validateClear(clear []string) error {
	for _, raw := range clear {
		if raw == "" {
			return fmt.Errorf("clear path: empty path")
		}
		parts := strings.Split(raw, ".")
		node := s
		prefix := ""
		for _, part := range parts {
			if part == "" {
				return fmt.Errorf("%s: invalid clear path: empty path segment", raw)
			}
			nextPath := joinPath(prefix, part)
			if node.Type != "object" {
				return fmt.Errorf("%s: clear path does not exist in schema", nextPath)
			}
			child, ok := node.Properties[part]
			if !ok {
				return fmt.Errorf("%s: unknown clear path", nextPath)
			}
			node = child
			prefix = nextPath
		}
	}
	return nil
}

func sortedKeys[V any](m map[string]V) []string {
	return jsonschema.SortedKeys(m)
}

func joinPath(path, key string) string {
	return jsonschema.JoinPath(path, key)
}

func indexPath(path string, index int) string {
	return jsonschema.IndexPath(path, index)
}

func displayPath(path string) string {
	return jsonschema.DisplayPath(path)
}

func typeName(v any) string {
	return jsonschema.TypeName(v)
}

func pathError(path, msg string) error {
	if path == "" {
		return fmt.Errorf("%s", msg)
	}
	return fmt.Errorf("%s: %s", path, msg)
}
