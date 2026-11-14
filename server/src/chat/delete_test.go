package chat_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// TestDeleteSession pins chat deletion: scroll forget + file removal.
func TestDeleteSession(t *testing.T) {
	t.Parallel()
	m, fs, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	if err := m.DeleteSession(ctx, info.ID); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	if len(fs.forgotten) != 1 || fs.forgotten[0] != info.ID {
		t.Fatalf("forgotten = %v", fs.forgotten)
	}
	if _, err := store.Chat(ctx, info.ID); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("Chat after delete = %v", err)
	}
	if err := m.DeleteSession(ctx, info.ID); !errors.Is(err, storage.ErrChatNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}
