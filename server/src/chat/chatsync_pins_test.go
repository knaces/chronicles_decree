//go:build chatsync_pins

package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestChatSyncPinCommittedSwipeKeepsRowID pins swipe identity: regenerating a
// committed current reply updates the same row, never delete-and-reinsert.
// Phase 3 owns the in-place committed swipe.
func TestChatSyncPinCommittedSwipeKeepsRowID(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.payload = partyPayload()

	tr := &scriptedTransport{replies: []string{"First reply.", "Second reply."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	original := turnWithText(turns, "First reply.")
	if original.ID == 0 {
		t.Fatalf("first reply not committed: %+v", turns)
	}

	if err := m.RegenerateTurn(ctx, chatID, original.ID, noopEmit); err != nil {
		t.Fatalf("RegenerateTurn: %v", err)
	}
	commitDrafts(t, m, chatID)

	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after swipe: %v", err)
	}
	swiped := turnWithText(turns, "Second reply.")
	if swiped.ID == 0 {
		t.Fatalf("swiped variant not committed: %+v", turns)
	}
	if swiped.ID != original.ID {
		t.Fatalf("swipe replaced the row: id %d -> %d (turns=%+v)", original.ID, swiped.ID, turns)
	}
	if swiped.Position != original.Position {
		t.Fatalf("swipe moved the row: position %v -> %v", original.Position, swiped.Position)
	}
	if n := countAssistant(turns); n != 1 {
		t.Fatalf("assistant rows = %d, want 1 (turns=%+v)", n, turns)
	}
}

// countAssistant lives with its only consumer so the default build (without
// the chatsync_pins tag) has no unused helper.
func countAssistant(turns []storage.ChatTurn) int {
	n := 0
	for _, turn := range turns {
		if turn.Role == "assistant" {
			n++
		}
	}
	return n
}
