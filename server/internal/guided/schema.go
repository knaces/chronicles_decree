package guided

import "chronicles-decree/server/internal/guided/grammar"

// FieldError is one schema or artifact validation failure at a dotted path.
type FieldError = grammar.FieldError

// JSONSchema is a compiled strict JSON-Schema subset for guided artifacts.
type JSONSchema = grammar.JSONSchema

// ParseSchema compiles a strict JSON schema object.
func ParseSchema(raw map[string]any) (*JSONSchema, error) { return grammar.ParseSchema(raw) }

// ParseSchemaText decodes strict JSON schema text and compiles it.
func ParseSchemaText(text string) (*JSONSchema, map[string]any, error) {
	return grammar.ParseSchemaText(text)
}

// CanonicalSchemaText renders a schema object as deterministic indented JSON.
func CanonicalSchemaText(raw map[string]any) (string, error) {
	return grammar.CanonicalSchemaText(raw)
}
