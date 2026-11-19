package storage_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestClearPromptRequests pins the debug payload cleanup for turns and drafts.
func TestClearPromptRequests(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	meta := storage.TurnMeta{Prompt: &storage.PromptMeta{
		Request:      json.RawMessage(`{"model":"test"}`),
		RequestBytes: 15,
	}}
	member := int64(0)
	turn, err := store.AppendChatTurnMeta(ctx, chatID, "user", &member, "hello", "", "", meta)
	if err != nil {
		t.Fatalf("AppendChatTurnMeta: %v", err)
	}
	variants := `[{"text":"hi","prompt":{"request":{"model":"test"},"request_bytes":15}}]`
	if err := store.PutTurnDraft(ctx, chatID, storage.TurnDraftRecord{
		DraftKey: "d1", GroupID: "g1", Slot: "main",
		Variants: variants, Meta: meta, UpdatedAt: 1,
	}); err != nil {
		t.Fatalf("PutTurnDraft: %v", err)
	}

	cleared, err := store.ClearPromptRequests(ctx, chatID)
	if err != nil {
		t.Fatalf("ClearPromptRequests: %v", err)
	}
	if cleared != 3 {
		t.Fatalf("cleared = %d, want 3", cleared)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 || turns[0].ID != turn.ID || turns[0].Meta.Prompt == nil {
		t.Fatalf("turn meta lost: %+v", turns)
	}
	if len(turns[0].Meta.Prompt.Request) != 0 || turns[0].Meta.Prompt.RequestBytes != 0 {
		t.Fatalf("turn request not cleared: %+v", turns[0].Meta.Prompt)
	}
	drafts, err := store.ListTurnDrafts(ctx, chatID)
	if err != nil {
		t.Fatalf("ListTurnDrafts: %v", err)
	}
	if len(drafts) != 1 || strings.Contains(drafts[0].Variants, "request") {
		t.Fatalf("draft request not cleared: %+v", drafts)
	}
}
