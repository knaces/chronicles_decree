package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestQuickReplyCRUD pins upsert/read/list/delete, append ordering, and
// reorder.
func TestQuickReplyCRUD(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()

	first, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{
		Name: "greet", Text: "Hello {{user}}.", Shortcut: "/hi", Category: "social",
	}, "")
	if err != nil {
		t.Fatalf("UpsertQuickReply: %v", err)
	}
	if first.ID == 0 || first.CreatedAt == 0 || first.UpdatedAt == 0 {
		t.Fatalf("row not stamped: %+v", first)
	}
	if first.Position <= 0 {
		t.Fatalf("position not assigned: %+v", first)
	}
	second, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{
		Name: "ooc", Text: "(OOC: keep it short.)",
	}, "")
	if err != nil {
		t.Fatalf("UpsertQuickReply second: %v", err)
	}
	if second.Position <= first.Position {
		t.Fatalf("positions not increasing: %v then %v", first.Position, second.Position)
	}

	// Upsert by name preserves creation time and position.
	updated, err := store.UpsertQuickReply(ctx, storage.QuickReplyRecord{
		Name: "greet", Text: "Hi there.", Shortcut: "/hello",
	}, "")
	if err != nil {
		t.Fatalf("UpsertQuickReply update: %v", err)
	}
	if updated.ID != first.ID || updated.CreatedAt != first.CreatedAt || updated.Position != first.Position {
		t.Fatalf("identity changed: %+v vs %+v", updated, first)
	}
	if updated.Text != "Hi there." || updated.Shortcut != "/hello" {
		t.Fatalf("update fields = %+v", updated)
	}

	list, err := store.ListQuickReplies(ctx)
	if err != nil {
		t.Fatalf("ListQuickReplies: %v", err)
	}
	if len(list) != 2 || list[0].Name != "greet" || list[1].Name != "ooc" {
		t.Fatalf("list = %+v", list)
	}

	if err := store.SetQuickReplyPositions(ctx, []string{"ooc", "greet"}); err != nil {
		t.Fatalf("SetQuickReplyPositions: %v", err)
	}
	list, err = store.ListQuickReplies(ctx)
	if err != nil {
		t.Fatalf("ListQuickReplies after reorder: %v", err)
	}
	if list[0].Name != "ooc" || list[1].Name != "greet" {
		t.Fatalf("reordered = %+v", list)
	}
	if err := store.SetQuickReplyPositions(ctx, []string{"missing"}); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("reorder missing = %v, want ErrNotFound", err)
	}

	if err := store.DeleteQuickReply(ctx, "greet"); err != nil {
		t.Fatalf("DeleteQuickReply: %v", err)
	}
	if _, err := store.GetQuickReply(ctx, "greet"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("deleted get = %v", err)
	}
	if err := store.DeleteQuickReply(ctx, "greet"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("double delete = %v", err)
	}
}
