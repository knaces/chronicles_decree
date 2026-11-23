package chat_test

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/lorebookmgr"
	"chronicles-decree/server/src/lorebooks"
)

// TestFavorites pins the per-chat starred shortlist: entry validation, the
// 24-star cap, missing-entry resolution, and panel reordering.
func TestFavorites(t *testing.T) {
	t.Parallel()
	m, _, lorebooksMgr, chatID := newBranchStack(t)
	ctx := context.Background()
	target := lorebookmgr.Target{Type: lorebookmgr.TypeChat, ID: strconv.FormatInt(chatID, 10)}

	for i := 1; i <= chat.MaxChatFavorites; i++ {
		name := "note " + strconv.Itoa(i)
		if _, err := lorebooksMgr.CreateEntry(ctx, target, name, lorebooks.Spec{Description: name}); err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		if _, err := m.AddFavorite(ctx, chatID, "chat", target.ID, name); err != nil {
			t.Fatalf("star %s: %v", name, err)
		}
	}
	if _, err := lorebooksMgr.CreateEntry(ctx, target, "overflow", lorebooks.Spec{Description: "x"}); err != nil {
		t.Fatalf("create overflow: %v", err)
	}
	if _, err := m.AddFavorite(ctx, chatID, "chat", target.ID, "overflow"); err == nil ||
		!strings.Contains(err.Error(), "at most") {
		t.Fatalf("cap error = %v", err)
	}

	// Re-starring an existing entry is idempotent, not a cap error.
	if _, err := m.AddFavorite(ctx, chatID, "chat", target.ID, "note 1"); err != nil {
		t.Fatalf("idempotent star: %v", err)
	}
	list, err := m.ListFavorites(ctx, chatID)
	if err != nil || len(list) != chat.MaxChatFavorites {
		t.Fatalf("favorites = %d, err=%v", len(list), err)
	}
	if list[0].Name != "note 1" || list[0].Spec == nil || list[0].Spec.Description != "note 1" {
		t.Fatalf("first favorite = %+v", list[0])
	}

	// Reorder reverses the panel order.
	ids := make([]int64, 0, len(list))
	for _, fav := range list {
		ids = append([]int64{fav.ID}, ids...)
	}
	if err := m.ReorderFavorites(ctx, chatID, ids); err != nil {
		t.Fatalf("reorder: %v", err)
	}
	list, err = m.ListFavorites(ctx, chatID)
	if err != nil || list[0].Name != "note 24" {
		t.Fatalf("reordered first = %+v, err=%v", list[0], err)
	}

	// Deleting the owning entry leaves a dangling, missing reference.
	if err := lorebooksMgr.DeleteEntry(ctx, target, "note 12"); err != nil {
		t.Fatalf("delete entry: %v", err)
	}
	list, err = m.ListFavorites(ctx, chatID)
	if err != nil {
		t.Fatalf("list after delete: %v", err)
	}
	for _, fav := range list {
		if fav.Name == "note 12" {
			if !fav.Missing || fav.Spec != nil {
				t.Fatalf("deleted favorite = %+v", fav)
			}
			return
		}
	}
	t.Fatalf("deleted entry still resolved: %+v", list)
}
