package universe_test

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/universe"
)

// TestCardFileNamesLoad pins the folder contract: <folder>/<folder>.json is
// the preferred card file, universe.json is the legacy fallback, and the
// folder-named file wins when both exist.
func TestCardFileNamesLoad(t *testing.T) {
	t.Parallel()
	root := t.TempDir()

	// Preferred: folder-named.
	dir := filepath.Join(root, "Mira")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "Mira.json"),
		[]byte(`{"name":"Mira","note":"folder-named"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	// Legacy: universe.json.
	writeFixture(t, root, "Legacy", `{"name":"Legacy","note":"legacy"}`)

	m := universe.New(root)
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if card, ok := m.Get("Mira"); !ok || card.Note != "folder-named" {
		t.Fatalf("folder-named card = %+v, %v", card, ok)
	}
	if card, ok := m.Get("Legacy"); !ok || card.Note != "legacy" {
		t.Fatalf("legacy card = %+v, %v", card, ok)
	}

	// Both files: the folder-named one wins, universe.json is ignored.
	if err := os.WriteFile(filepath.Join(dir, "universe.json"),
		[]byte(`{"name":"Mira","note":"stale"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := m.Load(); err != nil {
		t.Fatalf("reload: %v", err)
	}
	if card, _ := m.Get("Mira"); card.Note != "folder-named" {
		t.Fatalf("preference lost: %+v", card)
	}
}

// TestSaveUsesFolderCardName pins that new cards write <folder>.json and an
// edit keeps an existing legacy file in place.
func TestSaveUsesFolderCardName(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFixture(t, root, "Legacy", `{"name":"Legacy","note":"before"}`)
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}

	created, err := m.Save(universe.Universe{Name: "Fresh", Note: "new"}, false)
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	folder := filepath.Join(root, created.Name)
	if _, err := os.Stat(filepath.Join(folder, created.Name+".json")); err != nil {
		t.Fatalf("new card file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(folder, "universe.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("new folder should not have universe.json: %v", err)
	}

	// Editing the legacy card keeps its file name.
	if _, err := m.Save(universe.Universe{Name: "Legacy", Note: "after"}, true); err != nil {
		t.Fatalf("edit legacy: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "Legacy", "universe.json")); err != nil {
		t.Fatalf("legacy file moved on edit: %v", err)
	}
}

// TestCopyNormalizesCardFile pins that a copy writes <dst>.json and drops the
// copied legacy file.
func TestCopyNormalizesCardFile(t *testing.T) {
	t.Parallel()
	root := t.TempDir()
	writeFixture(t, root, "Source", `{"name":"Source","note":"copy me"}`)
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	copied, err := m.Copy("Source", "Dst")
	if err != nil {
		t.Fatalf("Copy: %v", err)
	}
	dir := filepath.Join(root, copied.Name)
	if _, err := os.Stat(filepath.Join(dir, copied.Name+".json")); err != nil {
		t.Fatalf("copied card file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "universe.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy file left behind: %v", err)
	}
}

// TestImportNormalizesCardFile pins folder import for both source names and
// the archive wrapper (a single root-level JSON under another folder name).
func TestImportNormalizesCardFile(t *testing.T) {
	t.Parallel()
	m, root := newImportManager(t)

	// Legacy source: universe.json.
	legacy := importFolder(t, "Imported")
	stored, action, err := m.Import(legacy, "skip")
	if err != nil || action != "added" {
		t.Fatalf("legacy import = %+v %q %v", stored, action, err)
	}
	legacyDir := filepath.Join(root, stored.Name)
	if _, err := os.Stat(filepath.Join(legacyDir, stored.Name+".json")); err != nil {
		t.Fatalf("normalized card: %v", err)
	}
	if _, err := os.Stat(filepath.Join(legacyDir, "universe.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy file left behind: %v", err)
	}

	// Folder-named source under a different name (archive wrapper): a single
	// JSON that is neither universe.json nor the enclosing folder's name.
	wrapped := t.TempDir()
	if err := os.WriteFile(filepath.Join(wrapped, "Wrapped Card.json"),
		[]byte(`{"name":"Wrapped","created_by":"kn","version":"1.0"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	stored, action, err = m.Import(wrapped, "skip")
	if err != nil || action != "added" || stored.Name != testCode+"_Wrapped" {
		t.Fatalf("wrapped import = %+v %q %v", stored, action, err)
	}
	if _, err := os.Stat(filepath.Join(root, stored.Name, stored.Name+".json")); err != nil {
		t.Fatalf("wrapped normalized card: %v", err)
	}
}

// TestCardFileIn pins resolution for extracted folders.
func TestCardFileIn(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	// Nothing yet.
	if _, err := universe.CardFileIn(dir); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("empty folder = %v, want ErrNotFound", err)
	}

	// Legacy only.
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(`{"name":"X"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := universe.CardFileIn(dir); err != nil || filepath.Base(got) != "universe.json" {
		t.Fatalf("legacy = %q, %v", got, err)
	}

	// Preferred wins.
	base := filepath.Base(dir)
	if err := os.WriteFile(filepath.Join(dir, base+".json"), []byte(`{"name":"X"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, err := universe.CardFileIn(dir); err != nil || filepath.Base(got) != base+".json" {
		t.Fatalf("preferred = %q, %v", got, err)
	}

	// Ambiguous extra JSON without a known name is rejected.
	other := t.TempDir()
	for _, name := range []string{"a.json", "b.json"} {
		if err := os.WriteFile(filepath.Join(other, name), []byte(`{}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := universe.CardFileIn(other); !errors.Is(err, universe.ErrNotFound) {
		t.Fatalf("ambiguous = %v, want ErrNotFound", err)
	}

	// A lone template.json is not a card.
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
	m, _ := newImportManager(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "universe.json"),
		[]byte(`{"name":"../evil"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := m.Import(dir, "skip"); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("unsafe name = %v, want validation", err)
	}
}
