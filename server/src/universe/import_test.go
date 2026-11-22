package universe_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/universe"
)

// importFolder builds a temporary extracted universe folder with a card,
// a character card, and an asset.
func importFolder(t *testing.T, cardName string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "universe.json"),
		[]byte(`{"name":"`+cardName+`","instructions":[{"name":"rules","instructions":"Narrate."}]}`), 0o644); err != nil {
		t.Fatalf("card: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "characters"), 0o755); err != nil {
		t.Fatalf("characters dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "characters", "knight.json"),
		[]byte(`{"name":"Knight","created_by":"knace","version":"1.0","description":{"content":"Oathbound."}}`), 0o644); err != nil {
		t.Fatalf("character: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatalf("assets dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "map.txt"), []byte("map"), 0o644); err != nil {
		t.Fatalf("asset: %v", err)
	}
	return dir
}

func newImportManager(t *testing.T) (*universe.Manager, string) {
	t.Helper()
	root := filepath.Join(t.TempDir(), "universes")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	m := universe.New(root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("load: %v", err)
	}
	return m, root
}

// TestImportModes pins skip/overwrite/copy and that the whole folder
// (characters + assets) comes along.
func TestImportModes(t *testing.T) {
	t.Parallel()
	m, root := newImportManager(t)
	folder := importFolder(t, "Imported")

	card, action, err := m.Import(folder, "skip")
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if action != "added" || card.Name != testCode+"_Imported" {
		t.Fatalf("import = %+v %q", card, action)
	}
	if len(card.Characters) != 1 || card.Characters[0].Name != "Knight" {
		t.Fatalf("characters = %+v", card.Characters)
	}
	if _, err := os.Stat(filepath.Join(root, testCode+"_Imported", "assets", "map.txt")); err != nil {
		t.Fatalf("asset not imported: %v", err)
	}

	// Identical re-import: duplicate, never a copy (even in copy mode).
	if _, action, err := m.Import(folder, "copy"); err != nil || action != "duplicate" {
		t.Fatalf("duplicate = %q, %v", action, err)
	}

	// skip: different content, unchanged, no error.
	changed := importFolder(t, "Imported")
	if err := os.WriteFile(filepath.Join(changed, "universe.json"),
		[]byte(`{"name":"Imported","note":"edited","instructions":[{"name":"rules","instructions":"Narrate."}]}`), 0o644); err != nil {
		t.Fatalf("rewrite: %v", err)
	}
	if _, action, err := m.Import(changed, "skip"); err != nil || action != "skipped" {
		t.Fatalf("skip = %q, %v", action, err)
	}

	// copy: renamed with the next slot, card rewritten.
	copied, action, err := m.Import(changed, "copy")
	if err != nil {
		t.Fatalf("copy: %v", err)
	}
	if action != "renamed" || copied.Name != testCode+"0_Imported" {
		t.Fatalf("copy = %+v %q", copied, action)
	}
	if _, err := os.Stat(filepath.Join(root, testCode+"0_Imported", testCode+"0_Imported.json")); err != nil {
		t.Fatalf("copied folder missing: %v", err)
	}

	// overwrite: replaces the private folder in place.
	updated := importFolder(t, "Imported")
	cardPath := filepath.Join(updated, "universe.json")
	if err := os.WriteFile(cardPath, []byte(`{"name":"Imported","note":"v2","instructions":[{"name":"rules","instructions":"Narrate."}]}`), 0o644); err != nil {
		t.Fatalf("rewrite: %v", err)
	}
	over, action, err := m.Import(updated, "overwrite")
	if err != nil {
		t.Fatalf("overwrite: %v", err)
	}
	if action != "overwritten" || over.Note != "v2" {
		t.Fatalf("overwrite = %+v %q", over, action)
	}
}

// TestImportVersionUpgrade pins same-creator version replacement.
func TestImportVersionUpgrade(t *testing.T) {
	t.Parallel()
	m, _ := newImportManager(t)
	dir := t.TempDir()
	write := func(version, createdBy, note string) {
		t.Helper()
		card := `{"name":"Imported","created_by":"` + createdBy +
			`","version":"` + version + `","note":"` + note + `"}`
		if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(card), 0o644); err != nil {
			t.Fatalf("write: %v", err)
		}
	}

	write("1.0", "alice", "one")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "added" {
		t.Fatalf("first = %q, %v", action, err)
	}

	// Same creator, higher version: update in place even with mode=skip.
	write("1.1", "alice", "two")
	card, action, err := m.Import(dir, "skip")
	if err != nil || action != "updated" || card.Note != "two" {
		t.Fatalf("upgrade = %+v %q %v", card, action, err)
	}

	// Lower version with different content: normal mode handling.
	write("1.0", "alice", "three")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "skipped" {
		t.Fatalf("downgrade = %q, %v", action, err)
	}

	// Different creator is never an auto-upgrade.
	write("2.0", "bob", "four")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "skipped" {
		t.Fatalf("other creator = %q, %v", action, err)
	}

	// Unparsable versions are never an auto-upgrade.
	write("draft", "alice", "five")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "skipped" {
		t.Fatalf("unparsable = %q, %v", action, err)
	}
}

// TestInstallTemplateCopiesShippedFolder pins the starter import: a loaded
// read-only template is not treated as an existing universe until a private
// copy exists.
func TestInstallTemplateCopiesShippedFolder(t *testing.T) {
	t.Parallel()
	templateRoot := filepath.Join(t.TempDir(), "templates")
	folder := filepath.Join(templateRoot, testCode+"_Tavern")
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	body := `{"name":"` + testCode + `_Tavern","instructions":[{"name":"rules","instructions":"Narrate."}]}`
	if err := os.WriteFile(filepath.Join(folder, testCode+"_Tavern.json"), []byte(body), 0o644); err != nil {
		t.Fatalf("card: %v", err)
	}
	root := filepath.Join(t.TempDir(), "universes")
	m := universe.NewOverlay(templateRoot, root)
	m.SetClock(fixedClock())
	if err := m.Load(); err != nil {
		t.Fatalf("load: %v", err)
	}
	if src := m.Source(testCode + "_Tavern"); src != "template" {
		t.Fatalf("source before import = %q", src)
	}
	card, action, err := m.InstallTemplate(testCode+"_Tavern", "skip")
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if action != "added" || card.Name != testCode+"_Tavern" {
		t.Fatalf("install = %+v %q", card, action)
	}
	if src := m.Source(testCode + "_Tavern"); src != "user" {
		t.Fatalf("source after import = %q", src)
	}
	if _, err := os.Stat(filepath.Join(root, testCode+"_Tavern", testCode+"_Tavern.json")); err != nil {
		t.Fatalf("private copy missing: %v", err)
	}
	if _, action, err := m.InstallTemplate(testCode+"_Tavern", "skip"); err != nil || action != "duplicate" {
		t.Fatalf("reinstall = %q, %v", action, err)
	}
	// A template edit only lands on reload/overwrite, and overwrite reads the
	// shipped folder (not the private copy it replaces).
	edited := `{"name":"` + testCode + `_Tavern","note":"fresh","instructions":[{"name":"rules","instructions":"Narrate."}]}`
	if err := os.WriteFile(filepath.Join(folder, testCode+"_Tavern.json"), []byte(edited), 0o644); err != nil {
		t.Fatalf("rewrite template: %v", err)
	}
	if card, action, err := m.InstallTemplate(testCode+"_Tavern", "skip"); err != nil || action != "skipped" || card.Note != "" {
		t.Fatalf("skip after edit = %+v %q %v", card, action, err)
	}
	card, action, err = m.InstallTemplate(testCode+"_Tavern", "overwrite")
	if err != nil || action != "overwritten" || card.Note != "fresh" {
		t.Fatalf("overwrite = %+v %q %v", card, action, err)
	}
	if src := m.Source(testCode + "_Tavern"); src != "user" {
		t.Fatalf("source after overwrite = %q", src)
	}
}

// TestImportRejectsBrokenFolder pins validation of an extracted folder.
func TestImportRejectsBrokenFolder(t *testing.T) {
	t.Parallel()
	m, _ := newImportManager(t)
	dir := t.TempDir()
	if _, _, err := m.Import(dir, "skip"); err == nil {
		t.Fatal("missing card file should fail")
	}
	if err := os.WriteFile(filepath.Join(dir, "universe.json"), []byte(`{"name":"../evil"}`), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	if _, _, err := m.Import(dir, "skip"); err == nil || !strings.Contains(err.Error(), "invalid name") {
		t.Fatalf("unsafe name = %v", err)
	}
}

// TestExportFolderPrefersOwningRoot pins which root backs an export.
func TestExportFolderPrefersOwningRoot(t *testing.T) {
	t.Parallel()
	templates := filepath.Join(t.TempDir(), "templates")
	private := filepath.Join(t.TempDir(), "private")
	writeFixture(t, templates, "Shared", `{"name":"Shared","instructions":[{"name":"rules","instructions":"Base."}]}`)
	writeFixture(t, private, "Mine", `{"name":"Mine","instructions":[{"name":"rules","instructions":"Mine."}]}`)
	m := universe.NewOverlay(templates, private)
	if err := m.Load(); err != nil {
		t.Fatalf("load: %v", err)
	}
	if folder, ok := m.ExportFolder("Shared"); !ok || !strings.HasPrefix(folder, templates) {
		t.Fatalf("template folder = %q", folder)
	}
	if folder, ok := m.ExportFolder("Mine"); !ok || !strings.HasPrefix(folder, private) {
		t.Fatalf("private folder = %q", folder)
	}
	if _, ok := m.ExportFolder("Missing"); ok {
		t.Fatal("missing universe should not export")
	}
}
