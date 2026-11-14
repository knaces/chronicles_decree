package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestDeleteChat pins handle close + file removal + idempotent error.
func TestDeleteChat(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	id, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, id, "user", &member, "hello", ""); err != nil {
		t.Fatalf("AppendChatTurn: %v", err)
	}
	if err := store.DeleteChat(ctx, id); err != nil {
		t.Fatalf("DeleteChat: %v", err)
	}
	if _, err := store.Chat(ctx, id); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("Chat after delete = %v", err)
	}
	ids, err := store.ChatIDs(ctx)
	if err != nil {
		t.Fatalf("ChatIDs: %v", err)
	}
	if len(ids) != 0 {
		t.Fatalf("ids after delete = %v", ids)
	}
	if err := store.DeleteChat(ctx, id); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}
