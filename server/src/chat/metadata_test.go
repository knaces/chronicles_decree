package chat_test

import (
	"context"
	"testing"
)

func TestReplyMetadata(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"hello"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("committed meta = %+v", last.Meta)
	}
	if last.Meta.Slot != "main" || last.Meta.AnchorTurnID == 0 || last.Meta.ReplyToTurnID == 0 {
		t.Fatalf("committed slot meta = %+v", last.Meta)
	}
}

func TestRegenerationMetadataRoundTrip(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first", "second"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	target := turns[len(turns)-1]
	if err := m.RegenerateTurn(ctx, chatID, target.ID, noopEmit); err != nil {
		t.Fatalf("RegenerateTurn: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after swipe: %v", err)
	}
	last := turns[len(turns)-1]
	if last.ID != target.ID || last.Text != "second" {
		t.Fatalf("swipe did not update the same row: before=%+v after=%+v", target, last)
	}
	if last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("committed meta = %+v", last.Meta)
	}
	if err := m.EditTurn(ctx, chatID, target.ID, "edited"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after edit: %v", err)
	}
	last = turns[len(turns)-1]
	if last.ID != target.ID || last.Text != "edited" {
		t.Fatalf("edit did not update the same row: %+v", last)
	}
	if last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("edited meta = %+v", last.Meta)
	}
}
