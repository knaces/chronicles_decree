package chat_test

import (
	"context"
	"testing"
)

// TestTurnEditingLease pins the start/end lease and the save-clears rule.
func TestTurnEditingLease(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	member := int64(0)
	turn, err := store.AppendChatTurn(ctx, chatID, "user", &member, "hello", "")
	if err != nil {
		t.Fatalf("AppendChatTurn: %v", err)
	}
	if err := m.SetTurnEditing(ctx, chatID, turn.ID, true); err != nil {
		t.Fatalf("start lease: %v", err)
	}
	if !m.IsEditing(chatID, turn.ID) {
		t.Fatal("lease should be live")
	}
	if err := m.SetTurnEditing(ctx, chatID, turn.ID, false); err != nil {
		t.Fatalf("end lease: %v", err)
	}
	if m.IsEditing(chatID, turn.ID) {
		t.Fatal("lease should be cleared")
	}

	// A successful edit clears a lease as a safety net (the UI may lose the
	// close event).
	if err := m.SetTurnEditing(ctx, chatID, turn.ID, true); err != nil {
		t.Fatalf("start lease: %v", err)
	}
	if err := m.EditTurn(ctx, chatID, turn.ID, "hello edited"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	if m.IsEditing(chatID, turn.ID) {
		t.Fatal("edit should clear the lease")
	}

	// Unknown turns cannot be leased.
	if err := m.SetTurnEditing(ctx, chatID, 9999, true); err == nil {
		t.Fatal("unknown turn lease should fail")
	}
}
