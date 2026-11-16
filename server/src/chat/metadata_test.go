package chat_test

import (
	"context"
	"testing"
)

func TestReplyDraftMetadata(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"hello"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	draft := draftBySlot(t, m, chatID, "main")
	if draft.OwnerKind != "universe" || draft.TargetKind != "user" || !draft.CanRegenerate {
		t.Fatalf("main draft = %+v", draft)
	}
	if len(draft.ReplyToTurnIDs) != 1 || draft.AnchorTurnID == 0 {
		t.Fatalf("main draft targets = %+v", draft)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("committed meta = %+v", last.Meta)
	}
	if last.Meta.GroupID == "" || last.Meta.Slot != "main" {
		t.Fatalf("committed group meta = %+v", last.Meta)
	}
}

func TestDraftRegenerationMetadataRoundTrip(t *testing.T) {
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
	draft := draftBySlot(t, m, chatID, "main")
	if draft.Total != 2 || draft.Meta.OwnerKind != "universe" || !draft.CanRegenerate {
		t.Fatalf("draft = %+v", draft)
	}
	if _, err := m.UpdateDraftVariant(ctx, chatID, draft.DraftKey, draft.Index, "edited"); err != nil {
		t.Fatalf("edit draft: %v", err)
	}
	if err := m.CommitGroup(ctx, chatID, draft.GroupID, true); err != nil {
		t.Fatalf("commit group: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after commit: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Text != "edited" || last.Meta.OwnerKind != "universe" || last.Meta.TargetKind != "user" {
		t.Fatalf("committed turn = %+v", last)
	}
}
