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
		"../../../defaults/defines/instructions.json",
		"../../../defaults/defines/formatting.json",
		"../../../defaults/configs/app.json",
		"../../../defaults/configs/scroll.json",
		"../../../defaults/universe/template.json",
		"../../../defaults/character/template.json",
	}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Skipf("template not present: %v", err)
		}
		var doc any
		expanded, err := Expand(raw)
		if err != nil {
			t.Fatalf("%s: expand: %v", path, err)
		}
		if err := json.Unmarshal(expanded, &doc); err != nil {
			t.Fatalf("%s: %v\n%s", path, err, expanded)
		}
	}
}

func TestTrailingCommas(t *testing.T) {
	t.Parallel()
	raw := []byte(`{
		"list": [1, 2,],
		"object": {"a": 1,},
		"text": "keep, } and , ] inside strings",
		// comment after a trailing comma
		"nested": {"b": [3,],},
	}`)
	var got map[string]any
	expanded, err := Expand(raw)
	if err != nil {
		t.Fatalf("expand: %v", err)
	}
	if err := json.Unmarshal(expanded, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got["text"] != "keep, } and , ] inside strings" {
		t.Fatalf("text = %v", got["text"])
	}
}

// TestExpandDelimiters pins the <<< ... >>> text syntax.
func TestExpandDelimiters(t *testing.T) {
	t.Parallel()
	raw := []byte(`{
		"quotes": <<<He said "hello" and left.>>>,
		"backslash": <<<C:\path\to\file>>>,
		"multiline": <<<line one
line two	tabbed>>>,
		"urls": <<<see http://example.test/a//b and /* keep */ this>>>,
		"empty": <<<>>>,
		"literal": "<<<not a delimiter>>>"
	}`)
	expanded, err := Expand(raw)
	if err != nil {
		t.Fatalf("Expand: %v", err)
	}
	var got map[string]string
	if err := json.Unmarshal(expanded, &got); err != nil {
		t.Fatalf("unmarshal: %v\n%s", err, expanded)
	}
	want := map[string]string{
		"quotes":    `He said "hello" and left.`,
		"backslash": `C:\path\to\file`,
		"multiline": "line one\nline two\ttabbed",
		"urls":      "see http://example.test/a//b and /* keep */ this",
		"empty":     "",
		"literal":   "<<<not a delimiter>>>",
	}
	for key, value := range want {
		if got[key] != value {
			t.Errorf("%s = %q, want %q", key, got[key], value)
		}
	}
}

func TestExpandUnterminated(t *testing.T) {
	t.Parallel()
	if _, err := Expand([]byte(`{"x": <<<no end}`)); err == nil {
		t.Fatal("unterminated delimiter should fail")
	}
}

func TestExpandDelimiterInsideStringStaysLiteral(t *testing.T) {
	t.Parallel()
	raw := []byte(`{"x": "a <<< b >>> c"}`)
	expanded, err := Expand(raw)
	if err != nil {
		t.Fatalf("Expand: %v", err)
	}
	var got map[string]string
	if err := json.Unmarshal(expanded, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if got["x"] != "a <<< b >>> c" {
		t.Fatalf("x = %q", got["x"])
	}
}

// TestBOMStripped pins B-19: a UTF-8 BOM added by a Windows editor does not
// stop defaults parsing.
func TestBOMStripped(t *testing.T) {
	t.Parallel()
	raw := []byte("\xef\xbb\xbf{\n\t\"app\": {\"port\": 8080}\n}")
	expanded, err := Expand(raw)
	if err != nil {
		t.Fatalf("Expand: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(expanded, &got); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if _, ok := got["app"]; !ok {
		t.Fatalf("app missing: %v", got)
	}
	if stripped := Strip(raw); stripped[0] == 0xef {
		t.Fatalf("Strip kept BOM: %q", stripped[:3])
	}
}
