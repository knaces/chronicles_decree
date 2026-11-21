package character_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/identity"
)

// TestTemplateFolderCardNames pins the folder contract: <folder>.json is
// preferred, character.json is the explicit fallback, a lone other JSON is
// legacy, root-level files keep their file name as key, and an ambiguous
// folder is reported instead of guessed.
func TestTemplateFolderCardNames(t *testing.T) {
	t.Parallel()
	m, root := newTemplateManager(t)
	ctx := context.Background()
	writeCharacterFile(t, root, "Mira/Mira.json",
		`{"name":"Mira","created_by":"knace","version":"1.0","description":{"content":"Folder named."}}`)
	writeCharacterFile(t, root, "Fallback/character.json",
		`{"name":"Fallback","created_by":"knace","version":"1.0","description":{"content":"Explicit."}}`)
	writeCharacterFile(t, root, "Legacy/legacy.json",
		`{"name":"Legacy","created_by":"knace","version":"1.0","description":{"content":"Single JSON."}}`)
	writeCharacterFile(t, root, "Ambiguous/a.json", `{"name":"A"}`)
	writeCharacterFile(t, root, "Ambiguous/b.json", `{"name":"B"}`)
	writeCharacterFile(t, root, "Root.json",
		`{"name":"Root","created_by":"knace","version":"1.0","description":{"content":"Root file."}}`)
	writeCharacterFile(t, root, "template.json", `{"name":"${name}"}`)

	report, err := m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("SyncTemplates: %v", err)
	}
	if report.Added != 4 {
		t.Fatalf("added = %d, want 4 (%+v)", report.Added, report)
	}
	if len(report.Warnings) != 1 || !strings.Contains(report.Warnings[0], "multiple card files") {
		t.Fatalf("warnings = %+v", report.Warnings)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	keys := map[string]string{}
	for _, c := range list {
		keys[c.SourceKey] = c.Name
	}
	for want, name := range map[string]string{
		"Mira":      "Mira",
		"Fallback":  "Fallback",
		"Legacy":    "Legacy",
		"Root.json": "Root",
	} {
		if keys[want] == "" {
			t.Errorf("missing key %q in %+v (name %q)", want, keys, name)
		}
	}
	if _, ok := keys["Ambiguous"]; ok {
		t.Errorf("ambiguous folder should be skipped: %+v", keys)
	}
}

// TestTemplateCanonicalCardFileName pins D9 discovery: the file named after
// the canonical entity wins over the generic fallback and a legacy
// display-named file; a plain self-named lone file still loads.
func TestTemplateCanonicalCardFileName(t *testing.T) {
	t.Parallel()
	m, root := newTemplateManager(t)
	ctx := context.Background()
	writeCharacterFile(t, root, "User/7L7_User.json",
		`{"name":"7L7_User","created_by":"knace","version":"1.0","persona":true,"description":{"content":"Canonical file."}}`)
	writeCharacterFile(t, root, "User/character.json",
		`{"name":"7L7_User","created_by":"knace","version":"1.0","persona":true,"description":{"content":"Generic fallback."}}`)
	writeCharacterFile(t, root, "Mira/Mira.json",
		`{"name":"Mira","created_by":"knace","version":"1.0","description":{"content":"Legacy display file."}}`)
	writeCharacterFile(t, root, "Mira/7L7_Mira.json",
		`{"name":"7L7_Mira","created_by":"knace","version":"1.0","description":{"content":"Canonical Mira."}}`)
	writeCharacterFile(t, root, "Lone/anything.json",
		`{"name":"7L7_Lone","created_by":"knace","version":"1.0","description":{"content":"Lone file."}}`)

	report, err := m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("SyncTemplates: %v", err)
	}
	if report.Added != 3 || len(report.Warnings) != 0 {
		t.Fatalf("sync = %+v", report)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	byName := map[string]string{}
	for _, c := range list {
		byName[identity.DisplayName(c.Name)] = c.Description.Content
	}
	if byName["User"] != "Canonical file." {
		t.Fatalf("User content = %q", byName["User"])
	}
	if byName["Mira"] != "Canonical Mira." {
		t.Fatalf("Mira content = %q", byName["Mira"])
	}
	if byName["Lone"] != "Lone file." {
		t.Fatalf("Lone content = %q", byName["Lone"])
	}
}

// TestTemplateKeyAdoption pins keeping the library row when a folder card is
// renamed from a legacy relative-path key to the folder key.
func TestTemplateKeyAdoption(t *testing.T) {
	t.Parallel()
	m, root := newTemplateManager(t)
	ctx := context.Background()

	// Seed the pre-folder-key layout directly: a template row keyed by the
	// relative file path, as older versions installed it.
	seed, err := m.Import(ctx, character.TemplateSource, "User/user.json", character.Character{
		Name: "User", CreatedBy: "knace", Version: "1.0", Persona: true,
		Description: character.Entry{Content: "POV."},
	})
	if err != nil {
		t.Fatalf("seed import: %v", err)
	}
	if seed.SourceKey != "User/user.json" {
		t.Fatalf("seed key = %q", seed.SourceKey)
	}

	// The folder now holds the preferred name with identical content: the
	// existing row is adopted (same ID, new key), not duplicated.
	writeCharacterFile(t, root, "User/User.json",
		`{"name":"User","created_by":"knace","version":"1.0","persona":true,"description":{"content":"POV."}}`)
	report, err := m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("adopt sync: %v", err)
	}
	if report.Added != 0 || report.Duplicates != 1 {
		t.Fatalf("adopt = %+v", report)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 1 || list[0].ID != seed.ID || list[0].SourceKey != "User" {
		t.Fatalf("adopted = %+v", list)
	}

	// A content upgrade through the folder key still updates the same row.
	writeCharacterFile(t, root, "User/User.json",
		`{"name":"User","created_by":"knace","version":"1.1","persona":true,"description":{"content":"POV v2."}}`)
	report, err = m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("upgrade sync: %v", err)
	}
	if report.Updated != 1 {
		t.Fatalf("upgrade = %+v", report)
	}
	updated, err := m.Get(ctx, seed.ID)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if updated.Description.Content != "POV v2." || updated.SourceKey != "User" {
		t.Fatalf("updated = %+v", updated)
	}
}
