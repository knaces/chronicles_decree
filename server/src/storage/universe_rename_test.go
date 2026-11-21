package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestRenameUniverseReferences pins the name-keyed reference migration: chat
// settings, the profile override, and imported character sources move together,
// while an unrelated chat and an existing target override block the rename.
func TestRenameUniverseReferences(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	otherID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat other: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, chatID, "universe.name", "7L7_Old"); err != nil {
		t.Fatalf("set chat universe: %v", err)
	}
	if err := store.SetUniverseSetting(ctx, otherID, "universe.name", "7L7_Other"); err != nil {
		t.Fatalf("set other universe: %v", err)
	}
	if err := store.SetUniverseOverride(ctx, "7L7_Old", `{"x":1}`); err != nil {
		t.Fatalf("set override: %v", err)
	}
	if _, err := store.InsertCharacter(ctx, storage.CharacterRecord{
		Name: "7L7_Knight", Source: "universe:7L7_Old", SourceKey: "knight",
	}); err != nil {
		t.Fatalf("insert character: %v", err)
	}

	report, err := store.RenameUniverseReferences(ctx, "7L7_Old", "7L7_New")
	if err != nil {
		t.Fatalf("RenameUniverseReferences: %v", err)
	}
	if report.Chats != 1 || report.Overrides != 1 || report.Characters != 1 {
		t.Fatalf("report = %+v", report)
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("chat settings: %v", err)
	}
	if settings["universe.name"] != "7L7_New" {
		t.Fatalf("chat universe = %q", settings["universe.name"])
	}
	other, err := store.GetUniverseSettings(ctx, otherID)
	if err != nil {
		t.Fatalf("other settings: %v", err)
	}
	if other["universe.name"] != "7L7_Other" {
		t.Fatalf("unrelated chat changed: %q", other["universe.name"])
	}
	if got, err := store.GetUniverseOverride(ctx, "7L7_New"); err != nil || got != `{"x":1}` {
		t.Fatalf("override after rename = %q, %v", got, err)
	}
	char, err := store.GetCharacterByName(ctx, "7L7_Knight")
	if err != nil {
		t.Fatalf("character: %v", err)
	}
	if char.Source != "universe:7L7_New" {
		t.Fatalf("character source = %q", char.Source)
	}

	// A target override already in use blocks the migration before any change.
	if err := store.SetUniverseSetting(ctx, chatID, "universe.name", "7L7_Old"); err != nil {
		t.Fatalf("reset chat universe: %v", err)
	}
	if err := store.SetUniverseOverride(ctx, "7L7_Old", `{"x":1}`); err != nil {
		t.Fatalf("reset override: %v", err)
	}
	if err := store.SetUniverseOverride(ctx, "7L7_New", `{"x":2}`); err != nil {
		t.Fatalf("target override: %v", err)
	}
	if _, err := store.RenameUniverseReferences(ctx, "7L7_Old", "7L7_New"); !errors.Is(err, storage.ErrInUse) {
		t.Fatalf("override conflict = %v", err)
	}
	settings, err = store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("settings after conflict: %v", err)
	}
	if settings["universe.name"] != "7L7_Old" {
		t.Fatalf("chat changed despite conflict: %q", settings["universe.name"])
	}
}
