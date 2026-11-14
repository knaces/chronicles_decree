package jsonc

import (
	"encoding/json"
	"os"
	"testing"
)

func TestStripPreservesStringsAndStructure(t *testing.T) {
	t.Parallel()
	raw := []byte(`{
		// line comment
		"url": "http://example.test/a//b",
		/* block
		   comment */
		"note": "keep /* this */ and // this",
		"n": 1
	}`)
	stripped := Strip(raw)
	var got map[string]any
	if err := json.Unmarshal(stripped, &got); err != nil {
		t.Fatalf("unmarshal stripped: %v\n%s", err, stripped)
	}
	if got["url"] != "http://example.test/a//b" {
		t.Fatalf("url = %v", got["url"])
	}
	if got["note"] != "keep /* this */ and // this" {
		t.Fatalf("note = %v", got["note"])
	}
}

func TestStripHandlesEscapedQuotes(t *testing.T) {
	t.Parallel()
	raw := []byte(`{"x":"a \" // b"}`)
	var got map[string]string
	if err := json.Unmarshal(Strip(raw), &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got["x"] != `a " // b` {
		t.Fatalf("x = %q", got["x"])
	}
}

func TestAnnotatedTemplatesParse(t *testing.T) {
	t.Parallel()
	paths := []string{
		"../../../templates/defaults.json",
		"../../../templates/universe/template.json",
		"../../../templates/character/template.json",
	}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Skipf("template not present: %v", err)
		}
		var doc any
		if err := json.Unmarshal(Strip(raw), &doc); err != nil {
			t.Fatalf("%s: %v\n%s", path, err, Strip(raw))
		}
	}
}
