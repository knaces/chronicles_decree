package space

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/defaults"
)

func TestValidateShippedTemplatesAtStartup(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "configs"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"app.jsonc", "profile.jsonc", "scroll.jsonc", "cache.jsonc"} {
		data, err := os.ReadFile(filepath.Join("..", "..", "defaults", "configs", name))
		if err != nil {
			t.Fatalf("read shipped %s: %v", name, err)
		}
		if err := os.WriteFile(filepath.Join(dir, "configs", name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(filepath.Join(dir, "universes"), 0o755); err != nil {
		t.Fatal(err)
	}
	bad := `{"name":"Bad","data":{"promptbook":["x"]}}`
	if err := os.WriteFile(filepath.Join(dir, "universes", "bad.json"), []byte(bad), 0o644); err != nil {
		t.Fatal(err)
	}
	defs, err := defaults.Load(dir)
	if err != nil {
		t.Fatalf("defaults.Load should succeed before template validation: %v", err)
	}
	err = ValidateShippedTemplates(defs)
	if err == nil || !strings.Contains(err.Error(), "universes/bad.json") || !strings.Contains(err.Error(), "promptbook") {
		t.Fatalf("ValidateShippedTemplates err = %v", err)
	}
	if err := os.Remove(filepath.Join(dir, "universes", "bad.json")); err != nil {
		t.Fatal(err)
	}
	if err := ValidateShippedTemplates(defs); err != nil {
		t.Fatalf("ValidateShippedTemplates valid = %v", err)
	}
}
