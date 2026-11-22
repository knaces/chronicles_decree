package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestUniverseRepoRoundTrip pins the universe/universe_character tables:
// upsert by name, imported provenance, rename, characters, and delete.
func TestUniverseRepoRoundTrip(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()

	if _, err := m.GetUniverse(ctx, "7L7_Base"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("empty get = %v, want ErrNotFound", err)
	}
	saved, err := m.SaveUniverse(ctx, storage.UniverseRecord{
		Name: "7L7_Base", Config: `{"name":"7L7_Base"}`, Source: "template", SourceKey: "Base",
		OriginVersion: "v1", EditedAt: 10,
	})
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if saved.ID == 0 || saved.CreatedAt == 0 {
		t.Fatalf("saved = %+v", saved)
	}

	// An update keeps the id and created_at.
	updated, err := m.SaveUniverse(ctx, storage.UniverseRecord{
		Name: "7L7_Base", Config: `{"name":"7L7_Base","note":"edited"}`,
		Source: "template", SourceKey: "Base", OriginVersion: "v1", EditedAt: 20,
	})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if updated.ID != saved.ID || updated.CreatedAt != saved.CreatedAt || updated.EditedAt != 20 {
		t.Fatalf("updated = %+v (saved %+v)", updated, saved)
	}
	bySource, err := m.GetUniverseBySource(ctx, "template", "Base")
	if err != nil || bySource.Name != "7L7_Base" {
		t.Fatalf("by source = %+v %v", bySource, err)
	}

	if err := m.PutUniverseCharacter(ctx, saved.ID, "mira", `{"name":"7L7_Mira"}`); err != nil {
		t.Fatalf("character: %v", err)
	}
	if err := m.PutUniverseCharacter(ctx, saved.ID, "mira", `{"name":"7L7_Mira","note":"x"}`); err != nil {
		t.Fatalf("character update: %v", err)
	}
	if err := m.PutUniverseCharacter(ctx, saved.ID, "ren", `{"name":"7L7_Ren"}`); err != nil {
		t.Fatalf("character 2: %v", err)
	}
	chars, err := m.ListUniverseCharacters(ctx, saved.ID)
	if err != nil || len(chars) != 2 || chars[0].Key != "mira" || chars[1].Key != "ren" {
		t.Fatalf("characters = %+v %v", chars, err)
	}
	if err := m.DeleteUniverseCharacter(ctx, saved.ID, "ren"); err != nil {
		t.Fatalf("delete character: %v", err)
	}
	if err := m.DeleteUniverseCharacter(ctx, saved.ID, "ren"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("delete missing character = %v", err)
	}

	if err := m.RenameUniverse(ctx, "7L7_Base", "7L7_Renamed", `{"name":"7L7_Renamed"}`); err != nil {
		t.Fatalf("rename: %v", err)
	}
	if _, err := m.GetUniverse(ctx, "7L7_Base"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("old name still there: %v", err)
	}
	renamed, err := m.GetUniverse(ctx, "7L7_Renamed")
	if err != nil || renamed.ID != saved.ID {
		t.Fatalf("renamed = %+v %v", renamed, err)
	}

	if err := m.DeleteUniverse(ctx, "7L7_Renamed"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := m.GetUniverse(ctx, "7L7_Renamed"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("deleted get = %v", err)
	}
	remaining, err := m.ListUniverseCharacters(ctx, saved.ID)
	if err != nil || len(remaining) != 0 {
		t.Fatalf("characters after delete = %+v %v", remaining, err)
	}
}

// TestUniverseCharacterCascade pins foreign_keys=ON plus the ON DELETE
// CASCADE rebuild: deleting the parent row directly clears the cast.
func TestUniverseCharacterCascade(t *testing.T) {
	t.Parallel()
	m, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = m.Close() })
	ctx := context.Background()
	universe, err := m.SaveUniverse(ctx, storage.UniverseRecord{
		Name: "7L7_Cascade", Config: `{"name":"7L7_Cascade"}`,
	})
	if err != nil {
		t.Fatalf("Save: %v", err)
	}
	if err := m.PutUniverseCharacter(ctx, universe.ID, "mira", `{"name":"7L7_Mira"}`); err != nil {
		t.Fatalf("character: %v", err)
	}
	var enabled int
	if err := m.Core().QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&enabled); err != nil || enabled != 1 {
		t.Fatalf("foreign_keys = %d %v", enabled, err)
	}
	if _, err := m.Core().ExecContext(ctx, `DELETE FROM universe WHERE id = ?`, universe.ID); err != nil {
		t.Fatalf("delete parent: %v", err)
	}
	if rows, err := m.ListUniverseCharacters(ctx, universe.ID); err != nil || len(rows) != 0 {
		t.Fatalf("cascade left rows = %+v %v", rows, err)
	}
}
