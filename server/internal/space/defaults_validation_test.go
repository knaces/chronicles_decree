package space

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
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

// Every shipped occasional instruction comes and goes, says when, and explains
// itself. One that needs something the profile may not have ships switched off.
func TestShippedLorebooks(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "defaults", "lorebooks", "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no shipped lorebooks: %v", err)
	}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var book lorebook.BundleItem
		if err := json.Unmarshal(raw, &book); err != nil {
			t.Fatal(err)
		}
		for _, item := range book.Entries {
			var spec lore.Spec
			if err := json.Unmarshal(item.Spec, &spec); err != nil {
				t.Fatal(err)
			}
			entry, err := lore.Normalize(item.Key, spec)
			if err != nil {
				t.Fatal(err)
			}
			if !entry.Transient || entry.TurnCount == 1 || !entry.ProbabilitySet || entry.IgnoreBudget {
				t.Errorf("%s: must be transient and join by chance: %+v", item.Key, entry)
			}
			if spec.Note == "" {
				t.Errorf("%s: has no note", item.Key)
			}
			if strings.Contains(spec.Description, "<image>") && entry.Enabled {
				t.Errorf("%s: needs a picture connection, so it ships off", item.Key)
			}
		}
	}
}
