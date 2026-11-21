package character_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/character"
)

// TestTemplateRenameAdoption pins content-first template sync: a renamed
// template folder re-keys the existing row instead of importing a duplicate,
// and a changed file updates the same row in place (versioning governs shared
// imports, not the shipped files).
func TestTemplateRenameAdoption(t *testing.T) {
	t.Parallel()
	m, root := newTemplateManager(t)
	ctx := context.Background()

	seed, err := m.Import(ctx, character.TemplateSource, "User", character.Character{
		Name: "User", CreatedBy: "knace", Version: "1.0", Persona: true,
		Description: character.Entry{Content: "POV."},
	})
	if err != nil {
		t.Fatalf("seed import: %v", err)
	}

	// The folder/name was renamed to its canonical identity; identical content
	// must be adopted, not added.
	writeCharacterFile(t, root, "7L7_User/7L7_User.json",
		`{"name":"7L7_User","created_by":"knace","version":"1.0","persona":true,"description":{"content":"POV."}}`)
	report, err := m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("rename sync: %v", err)
	}
	if report.Added != 0 {
		t.Fatalf("rename added a duplicate: %+v", report)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 1 || list[0].ID != seed.ID || list[0].SourceKey != "7L7_User" {
		t.Fatalf("adopted = %+v (seed id %d)", list, seed.ID)
	}

	// A shipped-file content change applies in place even without a version
	// bump; the row ID stays stable.
	writeCharacterFile(t, root, "7L7_User/7L7_User.json",
		`{"name":"7L7_User","created_by":"knace","version":"1.0","persona":true,"description":{"content":"POV v2."}}`)
	report, err = m.SyncTemplates(ctx, false)
	if err != nil {
		t.Fatalf("content sync: %v", err)
	}
	if report.Updated != 1 || report.Added != 0 {
		t.Fatalf("content change = %+v", report)
	}
	updated, err := m.Get(ctx, seed.ID)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if updated.Description.Content != "POV v2." || updated.SourceKey != "7L7_User" {
		t.Fatalf("updated = %+v", updated)
	}
}
