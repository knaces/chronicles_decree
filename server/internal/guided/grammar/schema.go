package grammar

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/jsonschema"
)

// FieldError is one schema or artifact validation failure at a dotted path.
type FieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

// JSONSchema is a compiled strict JSON-Schema subset for guided artifacts.
// Supported keywords: type, properties, required, additionalProperties, items,
// enum, minimum, maximum, exclusiveMinimum, description, title. Parsing and
// validation are delegated to the shared internal/jsonschema leaf package.
type JSONSchema struct {
	raw  map[string]any
	node *jsonschema.Node
}

// ParseSchema compiles a strict JSON schema object.
func ParseSchema(raw map[string]any) (*JSONSchema, error) {
	if len(raw) == 0 {
		return nil, fmt.Errorf("schema object is empty")
	}
	node, err := jsonschema.Parse(raw, "", jsonschema.GuidedDialect)
	if err != nil {
		return nil, err
	}
	return &JSONSchema{raw: raw, node: node}, nil
}

// ParseSchemaText decodes strict JSON schema text and compiles it.
func ParseSchemaText(text string) (*JSONSchema, map[string]any, error) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil, nil, fmt.Errorf("schema is empty")
	}
	var raw map[string]any
	if err := json.Unmarshal([]byte(trimmed), &raw); err != nil {
		return nil, nil, fmt.Errorf("schema is not valid JSON: %v", err)
	}
	if len(raw) == 0 {
		return nil, nil, fmt.Errorf("schema object is empty")
	}
	compiled, err := ParseSchema(raw)
	if err != nil {
		return nil, nil, err
	}
	return compiled, raw, nil
}

// Raw returns the original schema object.
func (s *JSONSchema) Raw() map[string]any {
	if s == nil {
		return nil
	}
	return s.raw
}

// CanonicalSchemaText renders a schema object as deterministic indented JSON
// used for the {{SCHEMA}} template variable and catalog responses.
func CanonicalSchemaText(raw map[string]any) (string, error) {
	data, err := json.MarshalIndent(raw, "", "  ")
	if err != nil {
		return "", fmt.Errorf("encode schema: %w", err)
	}
	return string(data), nil
}

// Validate checks v against the schema and returns every field error in
// deterministic order.
func (s *JSONSchema) Validate(v any) []FieldError {
	if s == nil || s.node == nil {
		return nil
	}
	errs := jsonschema.ValidateAll(s.node, v)
	if len(errs) == 0 {
		return nil
	}
	out := make([]FieldError, len(errs))
	for i, e := range errs {
		out[i] = FieldError{Path: e.Path, Message: e.Message}
	}
	return out
}
