package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckStoredShape(t *testing.T) {
	doc := func(from int, properties string) []byte {
		return []byte(fmt.Sprintf(`{"profile_data_from":%d,"profile_schema":{"type":"object","additionalProperties":false,"properties":{%s}}}`, from, properties))
	}
	const before = `"a":{"type":"object","additionalProperties":false,"properties":{
		"mode":{"type":"string","enum":["x","y"]},"n":{"type":"integer","minimum":1},
		"list":{"type":"array","items":{"type":"string"}}}}`
	path := filepath.Join(t.TempDir(), "defaults.json")
	if err := checkStoredShape(path, doc(1, before)); err != nil {
		t.Fatalf("first run: %v", err)
	}
	if err := os.WriteFile(path, doc(5, before), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		from int
		next string
		want string
	}{
		"same":            {5, before, ""},
		"added":           {5, before + `,"b":{"type":"string"}`, ""},
		"wider":           {5, strings.NewReplacer(`"x","y"`, `"x","y","z"`, `"minimum":1`, `"minimum":0`).Replace(before), ""},
		"removed setting": {5, strings.Replace(before, `"n":`, `"m":`, 1), "a.n: removed"},
		"removed group":   {5, `"b":{"type":"string"}`, "a: removed"},
		"other type":      {5, strings.Replace(before, `"integer"`, `"string"`, 1), "a.n: type integer became string"},
		"removed value":   {5, strings.Replace(before, `"x","y"`, `"x"`, 1), "a.mode: value y removed"},
		"narrower number": {5, strings.Replace(before, `"minimum":1`, `"minimum":2`, 1), "a.n: minimum is 2 now"},
		"other items":     {5, strings.Replace(before, `"items":{"type":"string"}`, `"items":{"type":"integer"}`, 1), "a.list[]: type string became integer"},
		"older refused":   {6, `"b":{"type":"string"}`, ""},
	} {
		t.Run(name, func(t *testing.T) {
			err := checkStoredShape(path, doc(tc.from, tc.next))
			if tc.want == "" && err != nil {
				t.Fatalf("unexpected: %v", err)
			}
			if tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want) || !strings.Contains(err.Error(), "oldestReadable")) {
				t.Fatalf("got %v, want %q", err, tc.want)
			}
		})
	}
}
