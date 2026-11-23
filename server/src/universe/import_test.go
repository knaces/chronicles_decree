package universe_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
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

// TestImportModes pins skip/overwrite/copy and that the character cards come
// along.
func TestImportModes(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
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

	// overwrite: replaces the stored card.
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
	m, _ := newManager(t, "")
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
	write("1.1", "alice", "two")
	card, action, err := m.Import(dir, "skip")
	if err != nil || action != "updated" || card.Note != "two" {
		t.Fatalf("upgrade = %+v %q %v", card, action, err)
	}
	write("1.0", "alice", "three")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "skipped" {
		t.Fatalf("downgrade = %q, %v", action, err)
	}
	write("2.0", "bob", "four")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "skipped" {
		t.Fatalf("other creator = %q, %v", action, err)
	}
	write("draft", "alice", "five")
	if _, action, err := m.Import(dir, "skip"); err != nil || action != "skipped" {
		t.Fatalf("unparsable = %q, %v", action, err)
	}
}

// TestInstallTemplateCopiesShippedFolder pins the starter import: a loaded
// read-only template is not treated as an existing universe until a profile
// copy exists.
func TestInstallTemplateCopiesShippedFolder(t *testing.T) {
	t.Parallel()
	templates := t.TempDir()
	writeFixture(t, templates, testCode+"_Tavern",
		`{"name":"`+testCode+`_Tavern","instructions":[{"name":"rules","instructions":"Narrate."}]}`)
	m, _ := newManager(t, templates)
	if src := m.Source(testCode + "_Tavern"); src != "" {
		t.Fatalf("source before install = %q", src)
	}
	card, action, err := m.InstallTemplate(testCode+"_Tavern", "skip")
	if err != nil {
		t.Fatalf("install: %v", err)
	}
	if action != "added" || card.Name != testCode+"_Tavern" {
		t.Fatalf("install = %+v %q", card, action)
	}
	if src := m.Source(testCode + "_Tavern"); src != "template" {
		t.Fatalf("source after install = %q", src)
	}
	if _, action, err := m.InstallTemplate(testCode+"_Tavern", "skip"); err != nil || action != "duplicate" {
		t.Fatalf("reinstall = %q, %v", action, err)
	}
	// A template edit only lands on overwrite; overwrite reads the shipped
	// folder, not the stored copy it replaces.
	edited := `{"name":"` + testCode + `_Tavern","note":"fresh","instructions":[{"name":"rules","instructions":"Narrate."}]}`
	if err := os.WriteFile(filepath.Join(templates, testCode+"_Tavern", "universe.json"), []byte(edited), 0o644); err != nil {
		t.Fatalf("rewrite template: %v", err)
	}
	if card, action, err := m.InstallTemplate(testCode+"_Tavern", "skip"); err != nil || action != "skipped" || card.Note != "" {
		t.Fatalf("skip after edit = %+v %q %v", card, action, err)
	}
	card, action, err = m.InstallTemplate(testCode+"_Tavern", "overwrite")
	if err != nil || action != "overwritten" || card.Note != "fresh" {
		t.Fatalf("overwrite = %+v %q %v", card, action, err)
	}
	if src := m.Source(testCode + "_Tavern"); src != "template" {
		t.Fatalf("source after overwrite = %q", src)
	}
}

// TestMigrateFoldersImportsLegacyCards pins the pre-DB folder migration.
func TestMigrateFoldersImportsLegacyCards(t *testing.T) {
	t.Parallel()
	m, store := newManager(t, "")
	root := filepath.Join(store.DataDir(), "universes")
	writeFixture(t, root, testCode+"_Mine",
		`{"name":"`+testCode+`_Mine","note":"legacy","images":[{"file":"cover.png"}],"instructions":[{"name":"rules","instructions":"Narrate."}]}`)
	if err := os.MkdirAll(filepath.Join(root, testCode+"_Mine", "images"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, testCode+"_Mine", "images", "cover.png"), []byte("\x89PNG\r\n\x1a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	count, err := m.MigrateFolders(context.Background(), root)
	if err != nil || count != 1 {
		t.Fatalf("migrate = %d %v", count, err)
	}
	card, ok := m.Get(testCode + "_Mine")
	if !ok || card.Note != "legacy" || m.Source(testCode+"_Mine") != "user" {
		t.Fatalf("migrated card = %+v %v", card, ok)
	}
	if _, err := m.ImageFile(testCode+"_Mine", "cover.png"); err != nil {
		t.Fatalf("image: %v", err)
	}
	if count, err := m.MigrateFolders(context.Background(), root); err != nil || count != 0 {
		t.Fatalf("second migrate = %d %v", count, err)
	}
}

// TestMigrateImagesMovesLegacyGallery pins the one-time gallery migration.
func TestMigrateImagesMovesLegacyGallery(t *testing.T) {
	t.Parallel()
	m, store := newManager(t, "")
	raw := `{"name":"7LE_Legacy","images":[{"file":"cover.png","note":"old"}],"instructions":[{"name":"rules","instructions":"Narrate."}]}`
	if _, err := store.SaveUniverse(context.Background(), storage.UniverseRecord{
		Name: "7LE_Legacy", Config: raw,
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
	dir := filepath.Join(store.DataDir(), "universes", "7LE_Legacy", "images")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "cover.png"), []byte("\x89PNG\r\n\x1a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	moved, err := m.MigrateImages(context.Background())
	if err != nil || moved != 1 {
		t.Fatalf("migrate = %d %v", moved, err)
	}
	card, ok := m.Get("7LE_Legacy")
	if !ok || len(card.Images) != 1 || card.Images[0].Note != "old" {
		t.Fatalf("card images = %+v %v", card.Images, ok)
	}
	if _, err := m.ImageFile("7LE_Legacy", "cover.png"); err != nil {
		t.Fatalf("image: %v", err)
	}
	updated, err := store.GetUniverse(context.Background(), "7LE_Legacy")
	if err != nil || strings.Contains(updated.Config, `"images"`) {
		t.Fatalf("config still carries images: %s", updated.Config)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("legacy dir remains: %v", err)
	}
}

// TestImportRejectsBrokenFolder pins validation of an extracted folder.
func TestImportRejectsBrokenFolder(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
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

// TestExportFilesProjectsStoredCard pins the bundle projection: card JSON,
// character files, and gallery files.
func TestExportFilesProjectsStoredCard(t *testing.T) {
	t.Parallel()
	m, _ := newManager(t, "")
	card := mustSave(t, m, universe.Universe{
		Name:         "Mine",
		Instructions: []universe.InstructionSet{{Name: "rules", Instructions: "Mine."}},
	})
	if _, _, err := m.CreateCharacter(card.Name, universe.CharacterCard{Name: "Mira"}); err != nil {
		t.Fatalf("create character: %v", err)
	}
	withImage, err := m.AddImage(card.Name, []byte("png"), ".png", "", nil)
	if err != nil {
		t.Fatalf("add image: %v", err)
	}
	imageName := withImage.Images[0].File
	files, err := m.ExportFiles(card.Name)
	if err != nil {
		t.Fatalf("ExportFiles: %v", err)
	}
	seen := map[string]bool{}
	for _, file := range files {
		seen[strings.ReplaceAll(file.Path, "\\", "/")] = true
	}
	if !seen["universe.json"] || !seen["characters/Mira.json"] {
		t.Fatalf("export paths = %v", seen)
	}
	hasImage := false
	for path := range seen {
		if strings.HasPrefix(path, "images/") {
			hasImage = true
		}
	}
	if !hasImage {
		t.Fatalf("gallery not exported: %v", seen)
	}
	for _, file := range files {
		if file.Path == "universe.json" &&
			(!strings.Contains(string(file.Data), `"images"`) ||
				!strings.Contains(string(file.Data), imageName)) {
			t.Fatalf("bundle card lost gallery metadata: %s", file.Data)
		}
	}
	if _, err := m.ExportFiles("Missing"); err == nil {
		t.Fatal("missing universe should not export")
	}
}
