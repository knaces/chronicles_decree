package guided_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/guided"
)

func TestTemplateParseAndRender(t *testing.T) {
	tpl, err := guided.ParseTemplate("Use {{SCHEMA}}.\n{{IF CONTEXT}}Context: {{CONTEXT}}\n{{END}}Say {{user}} and {{self}}.\n## BRIEF\n{{BRIEF}}\nTail")
	if err != nil {
		t.Fatalf("ParseTemplate: %v", err)
	}
	if err := guided.ValidateTemplateOverride("Use {{SCHEMA}}.\n{{IF CONTEXT}}Context: {{CONTEXT}}\n{{END}}Say {{user}} and {{self}}.\n## BRIEF\n{{BRIEF}}\nTail"); err != nil {
		t.Fatalf("ValidateTemplateOverride: %v", err)
	}
	rendered, err := tpl.Render(map[string]string{guided.VarSchema: `{"type":"object"}`, guided.VarContext: "world facts"}, "make a world")
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if !strings.Contains(rendered.Prefix, `Use {"type":"object"}.`) ||
		!strings.Contains(rendered.Prefix, "Context: world facts") ||
		!strings.Contains(rendered.Prefix, "{{user}}") || !strings.Contains(rendered.Prefix, "{{self}}") {
		t.Fatalf("Prefix = %q", rendered.Prefix)
	}
	if rendered.Brief != "make a world" || rendered.Suffix != "Tail" {
		t.Fatalf("Brief=%q Suffix=%q", rendered.Brief, rendered.Suffix)
	}
	if !strings.Contains(rendered.Prompt, "## BRIEF\nmake a world\nTail") {
		t.Fatalf("Prompt = %q", rendered.Prompt)
	}
	// Conditional omitted when context empty.
	rendered2, err := tpl.Render(map[string]string{guided.VarSchema: "S", guided.VarContext: ""}, "b")
	if err != nil {
		t.Fatalf("Render empty context: %v", err)
	}
	if strings.Contains(rendered2.Prefix, "Context:") {
		t.Fatalf("conditional rendered with empty context: %q", rendered2.Prefix)
	}
	msgs := rendered.Messages()
	if len(msgs) != 2 || msgs[0].Role != "system" || msgs[1].Role != "user" {
		t.Fatalf("Messages = %+v", msgs)
	}
	if !strings.Contains(msgs[1].Content, "make a world") || !strings.Contains(msgs[1].Content, "Tail") {
		t.Fatalf("user message = %q", msgs[1].Content)
	}
}

func TestTemplateSinglePassSubstitution(t *testing.T) {
	tpl, err := guided.ParseTemplate("{{CONTEXT}}{{BRIEF}}")
	if err != nil {
		t.Fatalf("ParseTemplate: %v", err)
	}
	rendered, err := tpl.Render(map[string]string{guided.VarContext: "literal {{BRIEF}} and {{SCHEMA}}"}, "brief-{{CONTEXT}}")
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	if rendered.Prefix != "literal {{BRIEF}} and {{SCHEMA}}" {
		t.Fatalf("Prefix = %q (single-pass violated)", rendered.Prefix)
	}
	if rendered.Brief != "brief-{{CONTEXT}}" {
		t.Fatalf("Brief = %q", rendered.Brief)
	}
}

func TestTemplateGrammarErrors(t *testing.T) {
	cases := []struct {
		name string
		text string
	}{
		{"empty", "   "},
		{"missing brief", "no split marker"},
		{"duplicate brief", "{{BRIEF}} {{BRIEF}}"},
		{"unclosed if", "{{IF CONTEXT}}x {{BRIEF}}"},
		{"stray end", "{{END}} {{BRIEF}}"},
		{"two conditionals", "{{IF CONTEXT}}a{{END}}{{IF SCHEMA}}b{{END}}{{BRIEF}}"},
		{"nested conditional", "{{IF CONTEXT}}{{IF SCHEMA}}a{{END}}{{END}}{{BRIEF}}"},
		{"brief in conditional", "{{IF CONTEXT}}{{BRIEF}}{{END}}"},
		{"unterminated tag", "x {{SCHEMA {{BRIEF}}"},
		{"stray braces", "a }} b {{BRIEF}}"},
		{"unknown tag syntax", "{{SCHEMA!}} {{BRIEF}}"},
		{"bad if name", "{{IF 9BAD}}x{{END}}{{BRIEF}}"},
		{"macro in if", "{{IF user}}x{{END}}{{BRIEF}}"},
		{"empty tag", "{{}} {{BRIEF}}"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := guided.ParseTemplate(tc.text); err == nil {
				t.Fatalf("ParseTemplate(%q) succeeded, want error", tc.text)
			}
		})
	}
}

func TestTemplateUnresolvedVariableValidation(t *testing.T) {
	if err := guided.ValidateTemplateOverride("{{SCHEMA}} {{BRIEF}}"); err != nil {
		t.Fatalf("valid override rejected: %v", err)
	}
	if err := guided.ValidateTemplateOverride("{{user}} {{universe}} {{BRIEF}}"); err != nil {
		t.Fatalf("runtime macros rejected: %v", err)
	}
	if err := guided.ValidateTemplateOverride("{{UNKNOWN}} {{BRIEF}}"); err == nil {
		t.Fatal("unknown variable accepted")
	}
	if err := guided.ValidateTemplateOverride("{{IF MISSING}}x{{END}}{{BRIEF}}"); err == nil {
		t.Fatal("unknown conditional variable accepted")
	}
	if err := guided.ValidateTemplateOverride("{{EXTRA}} {{BRIEF}}", "extra"); err != nil {
		t.Fatalf("allowed kind input rejected: %v", err)
	}
}

func TestTemplateRenderUnresolved(t *testing.T) {
	tpl, err := guided.ParseTemplate("{{SCHEMA}} {{BRIEF}}")
	if err != nil {
		t.Fatalf("ParseTemplate: %v", err)
	}
	if _, err := tpl.Render(map[string]string{}, "b"); err == nil {
		t.Fatal("Render without SCHEMA succeeded")
	}
}
