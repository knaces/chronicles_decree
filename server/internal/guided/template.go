package guided

import "chronicles-decree/server/internal/guided/grammar"

// This file re-exports the shared guided grammar leaf package used by both the
// defaults loader (startup validation) and the guided manager.

// Built-in template context variables supplied by the guided manager.
const (
	VarSchema  = grammar.VarSchema
	VarContext = grammar.VarContext
)

// Template is a parsed guided prompt template.
type Template = grammar.Template

// RenderedTemplate is the single-pass render result split at {{BRIEF}}.
type RenderedTemplate = grammar.RenderedTemplate

// ParseTemplate parses and validates one template's brace structure.
func ParseTemplate(text string) (*Template, error) { return grammar.ParseTemplate(text) }

// IsIdentifier reports whether value is a valid template variable identifier.
func IsIdentifier(value string) bool { return grammar.IsIdentifier(value) }
