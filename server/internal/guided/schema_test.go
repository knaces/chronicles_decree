package guided_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/guided"
)

func TestSchemaParseAndValidate(t *testing.T) {
	raw := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties": map[string]any{
			"name":  map[string]any{"type": "string"},
			"count": map[string]any{"type": "integer", "minimum": 1.0, "maximum": 5.0},
			"mode":  map[string]any{"type": "string", "enum": []any{"a", "b"}},
			"items": map[string]any{
				"type":  "array",
				"items": map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}, "required": []any{"id"}},
			},
		},
		"required": []any{"name", "count"},
	}
	schema, err := guided.ParseSchema(raw)
	if err != nil {
		t.Fatalf("ParseSchema: %v", err)
	}
	valid := map[string]any{
		"name":  "ok",
		"count": 2.0,
		"mode":  "a",
		"items": []any{map[string]any{"id": "x"}},
	}
	if errs := schema.Validate(valid); len(errs) != 0 {
		t.Fatalf("valid artifact errors = %+v", errs)
	}
	invalid := map[string]any{
		"count": 9.0,
		"mode":  "c",
		"items": []any{map[string]any{}, "bad"},
		"extra": true,
	}
	errs := schema.Validate(invalid)
	wantPaths := map[string]bool{
		"name":        true,
		"count":       true,
		"mode":        true,
		"items[0].id": true,
		"items[1]":    true,
		"extra":       true,
	}
	for path := range wantPaths {
		found := false
		for _, e := range errs {
			if e.Path == path {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("missing validation error at path %q (errors=%+v)", path, errs)
		}
	}
}

func TestSchemaParseStrictErrors(t *testing.T) {
	cases := []struct {
		name string
		raw  map[string]any
		want string
	}{
		{"empty", map[string]any{}, "empty"},
		{"missing type", map[string]any{"properties": map[string]any{}}, "missing required keyword \"type\""},
		{"unknown keyword", map[string]any{"type": "object", "oneOf": []any{}}, "unsupported schema keyword"},
		{"unknown type", map[string]any{"type": "date"}, "unsupported schema type"},
		{"array without items", map[string]any{"type": "array"}, "requires \"items\""},
		{"required undeclared", map[string]any{"type": "object", "properties": map[string]any{}, "required": []any{"x"}}, "not declared"},
		{"duplicate required", map[string]any{"type": "object", "properties": map[string]any{"x": map[string]any{"type": "string"}}, "required": []any{"x", "x"}}, "duplicate required"},
		{"properties on string", map[string]any{"type": "string", "properties": map[string]any{}}, "only valid for object"},
		{"empty enum", map[string]any{"type": "string", "enum": []any{}}, "must not be empty"},
		{"minimum on string", map[string]any{"type": "string", "minimum": 1.0}, "only valid for numeric"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := guided.ParseSchema(tc.raw)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("ParseSchema error = %v, want %q", err, tc.want)
			}
		})
	}
	if _, _, err := guided.ParseSchemaText("{bad json"); err == nil {
		t.Fatal("ParseSchemaText accepted invalid JSON")
	}
	if _, _, err := guided.ParseSchemaText(""); err == nil {
		t.Fatal("ParseSchemaText accepted empty text")
	}
	if err := guided.ValidateSchemaOverride(`{"type":"object"}`); err != nil {
		t.Fatalf("ValidateSchemaOverride valid: %v", err)
	}
	if err := guided.ValidateSchemaOverride(`{"type":"object","bad":1}`); err == nil {
		t.Fatal("ValidateSchemaOverride accepted unknown keyword")
	}
}

func TestExtractObject(t *testing.T) {
	numeric := []struct {
		name string
		raw  string
		want float64
	}{
		{"plain", `{"a": 1}`, 1},
		{"fenced", "```json\n{\"a\": 2}\n```", 2},
		{"fenced no lang", "```\n{\"a\": 3}\n```", 3},
		{"jsonc", "// note\n{\n  /* block */\n  \"a\": 4,\n}\n", 4},
		{"marks in comments", "{\n  // don't close } \"here\n  /* { \" */\n  \"a\": 6, // }\n}", 6},
		{"fence not closed", "```json\n{\"a\": 7}", 7},
		{"fence in a string", "{\"a\": 8, \"text\": \"Hi\\n```\\nHP 5\\n```\"}", 8},
		{"fence in a string in a fence", "```json\n{\"a\": 9, \"text\": \"Hi\\n```\\nHP 5\\n```\"}\n```", 9},
		{"braces before the fence", "It uses {{char}}.\n```json\n{\"a\": 10}\n```", 10},
		{"prose around", "Here is the object:\n{\"a\": 5}\nHope this helps!", 5},
	}
	for _, tc := range numeric {
		t.Run(tc.name, func(t *testing.T) {
			obj, failure := guided.ExtractObject(tc.raw)
			if failure != nil {
				t.Fatalf("ExtractObject failure = %+v", failure)
			}
			got, ok := obj["a"].(float64)
			if !ok || got != tc.want {
				t.Fatalf("obj = %+v, want a=%v", obj, tc.want)
			}
		})
	}
	obj, failure := guided.ExtractObject(`{"a": "}} not nested {{"}`)
	if failure != nil {
		t.Fatalf("braces in string failure = %+v", failure)
	}
	if got, _ := obj["a"].(string); got != "}} not nested {{" {
		t.Fatalf("braces in string = %+v", obj)
	}
}

func TestExtractObjectFailures(t *testing.T) {
	if _, f := guided.ExtractObject("   "); f == nil || f.Cause != "empty" || f.Truncated {
		t.Fatalf("empty failure = %+v", f)
	}
	if _, f := guided.ExtractObject(`{"a": 1`); f == nil || !f.Truncated || f.Cause != "unbalanced" {
		t.Fatalf("unbalanced failure = %+v", f)
	}
	if _, f := guided.ExtractObject("```json\n{\"a\": 1"); f == nil || !f.Truncated || f.Cause != "unbalanced" {
		t.Fatalf("cut off in a fence = %+v", f)
	}
	if _, f := guided.ExtractObject("[1, 2]"); f == nil || f.Cause != "not_object" {
		t.Fatalf("array failure = %+v", f)
	}
	if _, f := guided.ExtractObject(`{"a": }`); f == nil || f.Cause != "malformed" || f.Truncated {
		t.Fatalf("malformed failure = %+v", f)
	}
}
