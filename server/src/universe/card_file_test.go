package universe_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/universe"
)

// TestTemplateCardFileNames pins the shipped folder contract:
// <folder>/<folder>.json is preferred, universe.json is the legacy fallback,
// and the folder-named file wins when both exist.
func TestTemplateCardFileNames(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	dir := filepath.Join(root, "Mira")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "Mira.json"),
		[]byte(`{"name":"Mira","note":"folder-named"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	writeFixture(t, root, "Legacy", `{"name":"Legacy","note":"legacy"}`)
	if err := os.WriteFile(filepath.Join(dir, "universe.json"),
		[]byte(`{"name":"Mira","note":"stale"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	m, _ := newManager(t, root)
	list, _, err := m.TemplateUniverses()
	if err != nil || len(list) != 2 {
		t.Fatalf("catalog = %+v %v", list, err)
	}
	card, action, err := m.InstallTemplate("Mira", "skip")
	if err != nil || action != "added" || card.Note != "folder-named" {
		t.Fatalf("folder-named import = %+v %q %v", card, action, err)
	}
	legacy, action, err := m.InstallTemplate("Legacy", "skip")
	if err != nil || action != "added" || legacy.Note != "legacy" {
		t.Fatalf("legacy import = %+v %q %v", legacy, action, err)
	}
}

// TestImportNormalizesCard pins folder import for both source names and the
// archive wrapper (a single root-level JSON under another folder name).
func TestImportNormalizesCard(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")

	legacy := importFolder(t, "Imported")
	stored, action, err := m.Import(legacy, "skip")
	if err != nil || action != "added" || stored.Name != testCode+"_Imported" {
		t.Fatalf("legacy import = %+v %q %v", stored, action, err)
	}

	wrapped := t.TempDir()
	if err := os.WriteFile(filepath.Join(wrapped, "Wrapped Card.json"),
		[]byte(`{"name":"Wrapped","created_by":"kn","version":"1.0"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	stored, action, err = m.Import(wrapped, "skip")
	if err != nil || action != "added" || stored.Name != testCode+"_Wrapped" {
		t.Fatalf("wrapped import = %+v %q %v", stored, action, err)
	}
}

// TestCardFileIn pins resolution for extracted folders.
func TestCardFileIn(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	if _, err := universe.CardFileIn(dir); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("empty folder = %v, want ErrNotFound", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(`{"name":"X"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := universe.CardFileIn(dir); err != nil || filepath.Base(got) != "universe.json" {
		t.Fatalf("legacy = %q, %v", got, err)
	}
	base := filepath.Base(dir)
	if err := os.WriteFile(filepath.Join(dir, base+".json"), []byte(`{"name":"X"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := universe.CardFileIn(dir); err != nil || filepath.Base(got) != base+".json" {
		t.Fatalf("preferred = %q, %v", got, err)
	}
	other := t.TempDir()
	for _, name := range []string{"a.json", "b.json"} {
		if err := os.WriteFile(filepath.Join(other, name), []byte(`{}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := universe.CardFileIn(other); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("ambiguous = %v, want ErrNotFound", err)
	}
	tpl := t.TempDir()
	if err := os.WriteFile(filepath.Join(tpl, "template.json"), []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := universe.CardFileIn(tpl); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("template-only = %v, want ErrNotFound", err)
	}
}

// TestInvalidCardNameStillValidation keeps apperr mapping intact for imports.
func TestInvalidCardNameStillValidation(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "universe.json"),
		[]byte(`{"name":"../evil"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Import(dir, "skip"); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unsafe name = %v, want validation", err)
	}
}
