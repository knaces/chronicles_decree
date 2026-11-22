package character_test

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/storage"
)

func writeCharacterFile(t *testing.T, root, rel, body string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
}

func newTemplateManager(t *testing.T) (*character.Manager, string) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	root := t.TempDir()
	m := character.New(store)
	m.SetClock(fixedClock())
	m.SetTemplateRoot(root)
	return m, root
}

// TestTemplateCatalogAndSelection pins the starter/reload selector: only the
// chosen template keys import, skip leaves existing rows alone, and overwrite
// applies a changed file.
func TestTemplateCatalogAndSelection(t *testing.T) {
	t.Parallel()
	m, root := newTemplateManager(t)
	ctx := context.Background()
	writeCharacterFile(t, root, "Hero/hero.json",
		`{"name":"7L7_Hero","created_by":"knace","version":"1.0","description":{"content":"Brave."}}`)
	writeCharacterFile(t, root, "Sage/sage.json",
		`{"name":"7L7_Sage","created_by":"knace","version":"1.0","description":{"content":"Wise."}}`)

	catalog, warnings, err := m.TemplateCatalog(ctx)
	if err != nil || len(warnings) != 0 {
		t.Fatalf("catalog: %v %v", err, warnings)
	}
	if len(catalog) != 2 || catalog[0].Key != "Hero" || catalog[1].Key != "Sage" {
		t.Fatalf("catalog = %+v", catalog)
	}
	if catalog[0].Imported || catalog[1].Imported {
		t.Fatalf("catalog imported too early: %+v", catalog)
	}

	report, err := m.ImportTemplatesSelected(ctx, []string{"Hero"}, false)
	if err != nil {
		t.Fatalf("import Hero: %v", err)
	}
	if report.Added != 1 || report.Updated != 0 {
		t.Fatalf("import Hero = %+v", report)
	}
	catalog, _, err = m.TemplateCatalog(ctx)
	if err != nil {
		t.Fatalf("catalog 2: %v", err)
	}
	if !catalog[0].Imported || catalog[1].Imported {
		t.Fatalf("imported state = %+v", catalog)
	}

	// Skip does not update an existing row.
	writeCharacterFile(t, root, "Hero/hero.json",
		`{"name":"7L7_Hero","created_by":"knace","version":"1.1","description":{"content":"Changed."}}`)
	report, err = m.ImportTemplatesSelected(ctx, []string{"Hero"}, false)
	if err != nil {
		t.Fatalf("skip Hero: %v", err)
	}
	if report.Duplicates != 1 || report.Updated != 0 {
		t.Fatalf("skip Hero = %+v", report)
	}
	hero, err := m.GetByName(ctx, "7L7_Hero")
	if err != nil {
		t.Fatalf("GetByName: %v", err)
	}
	if hero.Description.Content != "Brave." {
		t.Fatalf("skip changed content: %+v", hero.Description)
	}

	// Overwrite applies the file; "*" selects the remaining card too.
	report, err = m.ImportTemplatesSelected(ctx, []string{"*"}, true)
	if err != nil {
		t.Fatalf("overwrite all: %v", err)
	}
	if report.Updated != 1 || report.Added != 1 {
		t.Fatalf("overwrite all = %+v", report)
	}
	hero, err = m.GetByName(ctx, "7L7_Hero")
	if err != nil || hero.Description.Content != "Changed." {
		t.Fatalf("overwrite hero = %+v, %v", hero.Description, err)
	}
}

// forced reloads, and broken-file warnings.
func TestSyncTemplates(t *testing.T) {
	t.Parallel()
	m, root := newTemplateManager(t)
	ctx := context.Background()
	writeCharacterFile(t, root, "User/user.json",
		`{"name":"User","created_by":"knace","version":"1.0","persona":true,"description":{"content":"POV."}}`)
	writeCharacterFile(t, root, "Hero/hero.json",
		`{"name":"7L7_Hero","created_by":"knace","version":"1.0","description":{"content":"Brave."}}`)
	// Shape documentation and non-JSON files are ignored.
	writeCharacterFile(t, root, "template.json", `{"name":"${name}"}`)
	writeCharacterFile(t, root, "README.txt", "not json")

	report, err := m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("SyncTemplates: %v", err)
	}
	if report.Added != 2 || report.Updated != 0 || report.Duplicates != 0 {
		t.Fatalf("first sync = %+v", report)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("seeded = %+v", list)
	}
	byKey := map[string]character.Character{}
	for _, c := range list {
		if c.Source != character.TemplateSource {
			t.Fatalf("source = %q", c.Source)
		}
		byKey[c.SourceKey] = c
	}
	if byKey["User"].Name == "" || byKey["Hero"].Name == "" {
		t.Fatalf("keys = %+v", byKey)
	}
	heroID := byKey["Hero"].ID

	// Unchanged files are duplicates and never duplicate rows.
	report, err = m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("second sync: %v", err)
	}
	if report.Added != 0 || report.Duplicates != 2 {
		t.Fatalf("second sync = %+v", report)
	}

	// A higher version upgrades in place (same id).
	writeCharacterFile(t, root, "Hero/hero.json",
		`{"name":"7L7_Hero","created_by":"knace","version":"1.1","description":{"content":"Braver."}}`)
	report, err = m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("upgrade sync: %v", err)
	}
	if report.Updated != 1 {
		t.Fatalf("upgrade = %+v", report)
	}
	hero, err := m.Get(ctx, heroID)
	if err != nil {
		t.Fatalf("Get hero: %v", err)
	}
	if hero.Description.Content != "Braver." || hero.ID != heroID {
		t.Fatalf("upgraded hero = %+v", hero)
	}

	// Template files are authoritative: an edit applies on the next scan even
	// without a version bump (versioning governs shared imports).
	writeCharacterFile(t, root, "Hero/hero.json",
		`{"name":"7L7_Hero","created_by":"knace","version":"1.1","description":{"content":"Edited file."}}`)
	report, err = m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("edit sync: %v", err)
	}
	if report.Updated != 1 || report.Skipped != 0 {
		t.Fatalf("edit = %+v", report)
	}
	hero, err = m.Get(ctx, heroID)
	if err != nil {
		t.Fatalf("Get hero after edit: %v", err)
	}
	if hero.Description.Content != "Edited file." {
		t.Fatalf("edited hero = %+v", hero)
	}
	// An explicit reload is still available and idempotent.
	report, err = m.SyncTemplates(ctx, true)
	if err != nil {
		t.Fatalf("force sync: %v", err)
	}
	if report.Updated != 0 || report.Duplicates != 2 {
		t.Fatalf("force = %+v", report)
	}

	// A broken file is reported, not fatal.
	writeCharacterFile(t, root, "Broken/broken.json", `{"name":`)
	report, err = m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("broken sync: %v", err)
	}
	if len(report.Warnings) != 1 {
		t.Fatalf("warnings = %+v", report.Warnings)
	}
}
