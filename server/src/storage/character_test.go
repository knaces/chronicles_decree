package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestCharacterCRUD pins insert/get/list/update/delete + JSON fields.
func TestCharacterCRUD(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	rec, err := store.InsertCharacter(ctx, storage.CharacterRecord{
		Name: "Mira", Note: "scout", Description: "A wandering scout.",
		PartySingleResponsePre: "Speak softly.", PartySingleResponsePost: "Stay terse.",
		ImageStyle: "watercolor", Tags: []string{"npc"},
		Config: `{"voice":"low"}`,
	})
	if err != nil {
		t.Fatalf("InsertCharacter: %v", err)
	}
	if rec.ID < 1 || rec.CreatedAt == 0 {
		t.Fatalf("record = %+v", rec)
	}

	got, err := store.GetCharacter(ctx, rec.ID)
	if err != nil {
		t.Fatalf("GetCharacter: %v", err)
	}
	if len(got.Tags) != 1 || got.Tags[0] != "npc" ||
		got.PartySingleResponsePre != "Speak softly." || got.ImageStyle != "watercolor" {
		t.Fatalf("fields = %+v", got)
	}
	if got.Config != `{"voice":"low"}` {
		t.Fatalf("config = %q", got.Config)
	}

	byName, err := store.GetCharacterByName(ctx, "Mira")
	if err != nil || byName.ID != rec.ID {
		t.Fatalf("GetCharacterByName = %+v, %v", byName, err)
	}

	list, err := store.ListCharacters(ctx)
	if err != nil || len(list) != 1 {
		t.Fatalf("ListCharacters = %+v, %v", list, err)
	}

	got.Name = "Mira Two"
	got.Description = "Edited."
	updated, err := store.UpdateCharacter(ctx, got)
	if err != nil {
		t.Fatalf("UpdateCharacter: %v", err)
	}
	if updated.Name != "Mira Two" || updated.Description != "Edited." {
		t.Fatalf("updated = %+v", updated)
	}
	if updated.CreatedAt != rec.CreatedAt {
		t.Fatalf("created_at changed: %d -> %d", rec.CreatedAt, updated.CreatedAt)
	}

	if err := store.DeleteCharacter(ctx, rec.ID); err != nil {
		t.Fatalf("DeleteCharacter: %v", err)
	}
	if _, err := store.GetCharacter(ctx, rec.ID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("get after delete = %v", err)
	}
	if err := store.DeleteCharacter(ctx, rec.ID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("delete missing = %v", err)
	}
}

// TestCharacterSourceLookup pins imported-card bookkeeping.
func TestCharacterSourceLookup(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	rec, err := store.InsertCharacter(ctx, storage.CharacterRecord{
		Name: "Card", Source: "universe:CYOA", SourceKey: "knight",
	})
	if err != nil {
		t.Fatalf("InsertCharacter: %v", err)
	}
	got, err := store.GetCharacterBySource(ctx, "universe:CYOA", "knight")
	if err != nil || got.ID != rec.ID {
		t.Fatalf("GetCharacterBySource = %+v, %v", got, err)
	}
	if _, err := store.GetCharacterBySource(ctx, "universe:CYOA", "missing"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("missing source = %v", err)
	}
}
