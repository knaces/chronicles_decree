package chat_test

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/src/chat"
)

// TestCreateDraftRejectsMissingGroup pins B-16: a generation that lands after
// its group was committed/deleted must not write an orphan draft.
func TestCreateDraftRejectsMissingGroup(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	if _, err := m.CreateDraft(context.Background(), chatID, chat.DraftState{
		GroupID: "gone", Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user", Variants: []string{"x"},
	}); err == nil {
		t.Fatal("draft for a missing group should be rejected")
	}
}

// TestRegenerateFailureRearmsAutosave pins C-06: a failed swipe re-arms the
// reopened group, so auto-commit restores the previous reply instead of
// leaving committed history in a timer-less carousel.
func TestRegenerateFailureRearmsAutosave(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"kept reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) < 2 {
		t.Fatalf("fixture turns = %+v", turns)
	}
	before := len(turns)
	reply := turns[len(turns)-1]

	m.SetReplyDeps(failingTransport{}, fakeSecrets{})
	m.DraftTimeout = 40 * time.Millisecond
	if err := m.RegenerateTurn(ctx, chatID, reply.ID, noopEmit); err == nil {
		t.Fatal("regeneration should fail")
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		restored, err := store.ListChatTurns(ctx, chatID)
		if err != nil {
			t.Fatalf("ListChatTurns: %v", err)
		}
		if len(restored) == before && restored[len(restored)-1].Text == "kept reply" {
			return
		}
		if time.Now().After(deadline) {
			groups, _ := m.ListDraftGroups(ctx, chatID)
			t.Fatalf("failed swipe stayed a carousel: turns=%+v groups=%+v", restored, groups)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
