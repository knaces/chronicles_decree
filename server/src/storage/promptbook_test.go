package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestPromptbookCRUD pins upsert/read/list/delete + ordering.
func TestPromptbookCRUD(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	first, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{
		Name: "style", Note: "tone", Text: "Write tersely.",
		Placement: "post", Scope: `["user"]`,
	}, 0)
	if err != nil {
		t.Fatalf("UpsertPromptbook: %v", err)
	}
	if first.Placement != "post" || first.Scope != `["user"]` {
		t.Fatalf("placement/scope = %q %q", first.Placement, first.Scope)
	}
	if first.CreatedAt == 0 || first.UpdatedAt == 0 {
		t.Fatalf("timestamps not set: %+v", first)
	}
	if first.Position <= 0 {
		t.Fatalf("position not assigned: %+v", first)
	}

	second, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{
		Name: "safety", Text: "No gore.",
	}, 0)
	if err != nil {
		t.Fatalf("UpsertPromptbook second: %v", err)
	}
	if second.Position <= first.Position {
		t.Fatalf("positions not increasing: %v then %v", first.Position, second.Position)
	}
	if second.Placement != "instruction" || second.Scope != `["user","party","universe"]` {
		t.Fatalf("default placement/scope = %q %q", second.Placement, second.Scope)
	}

	// Upsert by name updates in place and preserves created_at/position.
	updated, err := store.UpsertPromptbook(ctx, storage.PromptbookRecord{
		Name: "style", Text: "Write vividly.",
	}, 0)
	if err != nil {
		t.Fatalf("UpsertPromptbook update: %v", err)
	}
	if updated.ID != first.ID || updated.Position != first.Position {
		t.Fatalf("update changed identity: %+v vs %+v", first, updated)
	}
	if updated.CreatedAt != first.CreatedAt {
		t.Fatalf("created_at changed: %d -> %d", first.CreatedAt, updated.CreatedAt)
	}
	if updated.Note != "" {
		t.Fatalf("note not replaced: %q", updated.Note)
	}

	list, err := store.ListPromptbook(ctx)
	if err != nil {
		t.Fatalf("ListPromptbook: %v", err)
	}
	if len(list) != 2 || list[0].Name != "style" || list[1].Name != "safety" {
		t.Fatalf("list order wrong: %+v", list)
	}

	got, err := store.GetPromptbook(ctx, "style")
	if err != nil {
		t.Fatalf("GetPromptbook: %v", err)
	}
	if got.Text != "Write vividly." {
		t.Fatalf("text = %q", got.Text)
	}

	if err := store.DeletePromptbook(ctx, "style"); err != nil {
		t.Fatalf("DeletePromptbook: %v", err)
	}
	if _, err := store.GetPromptbook(ctx, "style"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("get after delete = %v, want ErrNotFound", err)
	}
	if err := store.DeletePromptbook(ctx, "style"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("delete missing = %v, want ErrNotFound", err)
	}
}
