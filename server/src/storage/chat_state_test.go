package storage_test

import (
	"context"
	"fmt"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestChatStateRepo pins per-row CRUD, ordering, and the lifted 64-entry
// limit.
func TestChatStateRepo(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	records := []storage.ChatStateRecord{
		{Name: "zeta", Text: "z", Order: 2, Section: "volatile", Enabled: true},
		{Name: "alpha", Text: "a", Order: 1, Section: "static", Enabled: true, Writable: true},
		{Name: "hidden", Text: "h", Enabled: false},
	}
	if err := store.ReplaceChatState(ctx, chatID, records); err != nil {
		t.Fatalf("ReplaceChatState: %v", err)
	}
	got, err := store.ListChatState(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatState: %v", err)
	}
	if len(got) != 3 || got[0].Name != "hidden" || got[1].Name != "alpha" || got[2].Name != "zeta" {
		t.Fatalf("state order = %+v", got)
	}
	if got[1].Writable != true || got[0].Enabled != false {
		t.Fatalf("flags lost: %+v", got)
	}

	// Put upserts by name and preserves the other rows.
	if err := store.PutChatState(ctx, chatID, storage.ChatStateRecord{
		Name: "alpha", Text: "a2", Section: "transient", Order: 3, Enabled: true,
	}); err != nil {
		t.Fatalf("PutChatState: %v", err)
	}
	if err := store.PutChatState(ctx, chatID, storage.ChatStateRecord{
		Name: "mood", Text: "wary", Enabled: true,
	}); err != nil {
		t.Fatalf("PutChatState new: %v", err)
	}
	got, _ = store.ListChatState(ctx, chatID)
	if len(got) != 4 {
		t.Fatalf("after put = %+v", got)
	}
	var alpha storage.ChatStateRecord
	for _, rec := range got {
		if rec.Name == "alpha" {
			alpha = rec
		}
	}
	if alpha.Text != "a2" || alpha.Section != "transient" || alpha.Order != 3 {
		t.Fatalf("alpha not upserted: %+v", alpha)
	}

	if err := store.DeleteChatState(ctx, chatID, "mood"); err != nil {
		t.Fatalf("DeleteChatState: %v", err)
	}
	got, _ = store.ListChatState(ctx, chatID)
	if len(got) != 3 {
		t.Fatalf("after delete = %+v", got)
	}

	// The old 64-entry cap is lifted (the table supports larger lists).
	many := make([]storage.ChatStateRecord, 100)
	for i := range many {
		many[i] = storage.ChatStateRecord{
			Name: fmt.Sprintf("note-%03d", i), Text: "x", Enabled: true,
		}
	}
	if err := store.ReplaceChatState(ctx, chatID, many); err != nil {
		t.Fatalf("large replace: %v", err)
	}
	if got, _ := store.ListChatState(ctx, chatID); len(got) != 100 {
		t.Fatalf("large list = %d", len(got))
	}
}
