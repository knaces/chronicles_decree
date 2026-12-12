package chat_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/chat"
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

// TestRegenerationMetadataRoundTrip pins the destructive row shape: a
// regenerated primary is a new id at the same position with the same ownership
// metadata, and a later edit keeps that row's identity.
func TestRegenerationMetadataRoundTrip(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first", "second"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	target := turns[len(turns)-1]
	if view := runRegenerate(t, m, chatID, turns[0].ID); view.State != chat.JobDone {
		t.Fatalf("regenerate job = %+v", view)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after regenerate: %v", err)
	}
	last := turns[len(turns)-1]
	if last.ID == target.ID || last.Position != target.Position || last.Text != "second" {
		t.Fatalf("regenerated row = %+v, want a new id at %v with the new text", last, target.Position)
	}
	if last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("committed meta = %+v", last.Meta)
	}
	newID := last.ID
	if err := m.EditTurn(ctx, chatID, newID, "edited"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after edit: %v", err)
	}
	last = turns[len(turns)-1]
	if last.ID != newID || last.Text != "edited" {
		t.Fatalf("edit did not update the same row: %+v", last)
	}
	if last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("edited meta = %+v", last.Meta)
	}
}
