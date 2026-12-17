package jsonschema

import (
	"encoding/json"
	"testing"
)

func TestCatalogDialectRequiredAndClosedObjects(t *testing.T) {
	raw := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties": map[string]any{
			"name":     map[string]any{"type": "string", "enum": []any{"a", "b"}},
			"count":    map[string]any{"type": "integer", "minimum": 1.0, "maximum": 5.0},
			"ratio":    map[string]any{"type": "number", "exclusiveMinimum": 0.0},
			"optional": map[string]any{"type": "boolean", "optional": true},
			"tags":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
		},
	}
	node, err := Parse(raw, "schema", CatalogDialect)
	if err != nil {
		t.Fatalf("Parse catalog: %v", err)
	}
	valid := map[string]any{
		"name":  "a",
		"count": float64(2),
		"ratio": 0.5,
		"tags":  []any{"x", "y"},
	}
	if err := ValidateFirst(node, valid); err != nil {
		t.Fatalf("valid catalog value rejected: %v", err)
	}
	// Properties are required by default; optional is skipped.
	missingOptional := map[string]any{
		"name": "a", "count": float64(2), "ratio": 0.5, "tags": []any{},
	}
	if err := ValidateFirst(node, missingOptional); err != nil {
		t.Fatalf("optional property required: %v", err)
	}
	missingRequired := map[string]any{
		"name": "a", "ratio": 0.5, "tags": []any{},
	}
	if err := ValidateFirst(node, missingRequired); err == nil || err.Path != "count" || err.Message != "missing required property" {
		t.Fatalf("missing required err = %+v, want count missing required property", err)
	}
	// Closed objects reject unknown properties first.
	withExtra := map[string]any{
		"name": "a", "count": float64(2), "ratio": 0.5, "tags": []any{}, "extra": true,
	}
	if err := ValidateFirst(node, withExtra); err == nil || err.Path != "extra" || err.Message != "unknown property" {
		t.Fatalf("unknown property err = %+v", err)
	}
	// Numeric constraints, array items, and enum use shared core checks.
	badRatio := map[string]any{
		"name": "a", "count": float64(2), "ratio": 0.0, "tags": []any{},
	}
	if err := ValidateFirst(node, badRatio); err == nil || err.Path != "ratio" || err.Message != "value 0 must be greater than exclusiveMinimum 0" {
		t.Fatalf("exclusiveMinimum err = %+v", err)
	}
	badTag := map[string]any{
		"name": "a", "count": float64(2), "ratio": 0.5, "tags": []any{"x", 2.0},
	}
	if err := ValidateFirst(node, badTag); err == nil || err.Path != "tags[1]" {
		t.Fatalf("array item err = %+v", err)
	}
	badEnum := map[string]any{
		"name": "c", "count": float64(2), "ratio": 0.5, "tags": []any{},
	}
	if err := ValidateFirst(node, badEnum); err == nil || err.Path != "name" || err.Message != "value is not one of the allowed enum values" {
		t.Fatalf("enum err = %+v", err)
	}
}

func TestGuidedDialectOpenObjectsAndCollectAll(t *testing.T) {
	raw := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties": map[string]any{
			"name":  map[string]any{"type": "string"},
			"count": map[string]any{"type": "integer", "minimum": 1.0, "maximum": 5.0},
			"items": map[string]any{
				"type":  "array",
				"items": map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}, "required": []any{"id"}},
			},
		},
		"required": []any{"name", "count"},
	}
	node, err := Parse(raw, "", GuidedDialect)
	if err != nil {
		t.Fatalf("Parse guided: %v", err)
	}
	// Objects allow additional properties by default.
	open := map[string]any{
		"type":       "object",
		"properties": map[string]any{"a": map[string]any{"type": "string"}},
		"required":   []any{"a"},
	}
	openNode, err := Parse(open, "", GuidedDialect)
	if err != nil {
		t.Fatalf("Parse open guided: %v", err)
	}
	if errs := ValidateAll(openNode, map[string]any{"a": "x", "extra": 1.0}); len(errs) != 0 {
		t.Fatalf("guided open object rejected extra: %+v", errs)
	}

	errs := ValidateAll(node, map[string]any{
		"name":  1.0,
		"count": 9.0,
		"items": []any{map[string]any{}, "bad"},
		"extra": true,
	})
	wantPaths := map[string]bool{
		"name":        true,
		"count":       true,
		"items[0].id": true,
		"items[1]":    true,
		"extra":       true,
	}
	got := map[string]int{}
	for _, e := range errs {
		got[e.Path]++
	}
	for path := range wantPaths {
		if got[path] == 0 {
			t.Errorf("missing guided validation error at %q (errs=%+v)", path, errs)
		}
	}
	// Required is explicit (no properties are required unless listed).
	optionalNode, err := Parse(map[string]any{"type": "object", "properties": map[string]any{"a": map[string]any{"type": "string"}}}, "", GuidedDialect)
	if err != nil {
		t.Fatalf("Parse optional guided: %v", err)
	}
	if errs := ValidateAll(optionalNode, map[string]any{}); len(errs) != 0 {
		t.Fatalf("guided object without required rejected missing property: %+v", errs)
	}
}

func TestCrossDialectCoreAgreementAndDialectDifferences(t *testing.T) {
	raw := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties": map[string]any{
			"mode":  map[string]any{"type": "string", "enum": []any{"a", "b"}},
			"count": map[string]any{"type": "integer", "minimum": 1.0, "maximum": 3.0},
		},
		"required": []any{"mode"},
	}
	if _, err := Parse(raw, "schema", CatalogDialect); err == nil {
		t.Fatal("catalog accepted required keyword")
	}
	if _, err := Parse(raw, "", GuidedDialect); err != nil {
		t.Fatalf("guided parse with required: %v", err)
	}
	// Shared core constraints agree between dialects.
	sameSchema := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"properties": map[string]any{
			"mode":  map[string]any{"type": "string", "enum": []any{"a", "b"}},
			"count": map[string]any{"type": "integer", "minimum": 1.0, "maximum": 3.0},
			"tags":  map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
		},
	}
	catNode, err := Parse(sameSchema, "schema", CatalogDialect)
	if err != nil {
		t.Fatalf("Parse catalog same: %v", err)
	}
	guidedNode, err := Parse(sameSchema, "", GuidedDialect)
	if err != nil {
		t.Fatalf("Parse guided same: %v", err)
	}
	value := map[string]any{
		"mode": "c", "count": 9.0, "tags": []any{"ok", 5.0},
	}
	if err := ValidateFirst(catNode, value); err == nil {
		t.Fatal("catalog accepted invalid value")
	}
	if errs := ValidateAll(guidedNode, value); len(errs) != 3 {
		t.Fatalf("guided invalid errors = %+v, want enum/min/max/tags item failures", errs)
	}
	// Catalog enforces default-required properties and closed objects; guided
	// does not.
	if err := ValidateFirst(catNode, map[string]any{}); err == nil {
		t.Fatal("catalog accepted empty object despite required-by-default")
	}
	if errs := ValidateAll(guidedNode, map[string]any{}); len(errs) != 0 {
		t.Fatalf("guided rejected empty object without required list: %+v", errs)
	}
	// Guided valuesEqual is shallow for enum composites; catalog compares deep.
	composite := map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "enum": []any{[]any{"a"}}}
	catEnum, err := Parse(composite, "schema", CatalogDialect)
	if err != nil {
		t.Fatalf("catalog parse composite enum: %v", err)
	}
	if err := ValidateFirst(catEnum, []any{"a"}); err != nil {
		t.Fatalf("catalog deep enum comparison rejected equal array: %v", err)
	}
	guidedEnum, err := Parse(composite, "", GuidedDialect)
	if err != nil {
		t.Fatalf("guided parse composite enum: %v", err)
	}
	if errs := ValidateAll(guidedEnum, []any{"a"}); len(errs) != 1 || errs[0].Message != "value is not one of the allowed enum values" {
		t.Fatalf("guided shallow enum comparison changed: %+v", errs)
	}
	// JSON numeric representations normalize across the shared core.
	numNode, err := Parse(map[string]any{"type": "integer", "minimum": 1.0, "maximum": 2.0}, "", GuidedDialect)
	if err != nil {
		t.Fatalf("Parse num: %v", err)
	}
	if errs := ValidateAll(numNode, json.Number("2")); len(errs) != 0 {
		t.Fatalf("json.Number integer rejected: %+v", errs)
	}
}
