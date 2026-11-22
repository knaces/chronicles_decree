package character

import (
	"os"
	"path/filepath"
	"testing"
)

// TestShippedCharacterTemplatesParse guards the default cast in
// defaults/character: every folder card must pass the same normalization and
// validation used for profile saves.
func TestShippedCharacterTemplatesParse(t *testing.T) {
	t.Parallel()
	files, err := filepath.Glob("../../../defaults/character/*/*.json")
	if err != nil {
		t.Fatalf("glob: %v", err)
	}
	if len(files) == 0 {
		t.Fatal("no shipped character templates found")
	}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatalf("read %s: %v", file, err)
		}
		sheet, err := ParseSheet(raw)
		if err != nil {
			t.Fatalf("%s: %v", file, err)
		}
		if sheet.Name == "" {
			t.Fatalf("%s: missing name", file)
		}
		if !sheet.Persona && sheet.Description.Content == "" {
			t.Fatalf("%s: NPC template has no description", file)
		}
	}
}
