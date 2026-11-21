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

// TestSyncTemplates pins launch seeding, idempotency, version upgrades,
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
