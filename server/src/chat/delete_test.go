package chat_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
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

// TestDeleteTurnsFromAssistantLeavesPrompt pins the range-only contract:
// deleting from an assistant reply removes that reply and everything after it,
// never the prompt before the range. The surviving prompt is the tail (generate
// reply); deleting it separately rewinds to the previous reply.
func TestDeleteTurnsFromAssistantLeavesPrompt(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	user := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "one"); err != nil {
		t.Fatalf("AppendTurn 1: %v", err)
	}
	if _, err := m.AppendReplyMeta(ctx, info.ID, nil, "reply one", "", "", storage.TurnMeta{GroupID: "g1", Slot: "main"}); err != nil {
		t.Fatalf("AppendReplyMeta 1: %v", err)
	}
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "two"); err != nil {
		t.Fatalf("AppendTurn 2: %v", err)
	}
	reply, err := m.AppendReplyMeta(ctx, info.ID, nil, "reply two", "", "", storage.TurnMeta{GroupID: "g2", Slot: "main"})
	if err != nil {
		t.Fatalf("AppendReplyMeta 2: %v", err)
	}

	deleted, _, err := m.DeleteTurnsFrom(ctx, info.ID, reply.ID, true)
	if err != nil {
		t.Fatalf("DeleteTurnsFrom: %v", err)
	}
	if deleted != 1 {
		t.Fatalf("deleted = %d, want 1 (the reply only)", deleted)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 3 || turns[0].Text != "one" || turns[1].Text != "reply one" || turns[2].Text != "two" {
		t.Fatalf("remaining turns = %+v", turns)
	}
	if turns[len(turns)-1].Role != "user" {
		t.Fatalf("tail role = %q, want the surviving prompt", turns[len(turns)-1].Role)
	}

	// Deleting the prompt itself rewinds one exchange.
	if err := m.DeleteTurn(ctx, info.ID, turns[2].ID); err != nil {
		t.Fatalf("DeleteTurn prompt: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after prompt delete: %v", err)
	}
	if len(turns) != 2 || turns[1].Text != "reply one" || turns[1].Role != "assistant" {
		t.Fatalf("turns after prompt delete = %+v", turns)
	}
}

// TestDeleteTurnsFromLeavesOlderBarePrompts pins that a range delete never
// sweeps prompts before the range, including one left bare by an earlier
// delete.
func TestDeleteTurnsFromLeavesOlderBarePrompts(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	user := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "first"); err != nil {
		t.Fatalf("AppendTurn first: %v", err)
	}
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "second"); err != nil {
		t.Fatalf("AppendTurn second: %v", err)
	}
	reply, err := m.AppendReplyMeta(ctx, info.ID, nil, "reply second", "", "", storage.TurnMeta{GroupID: "g1", Slot: "main"})
	if err != nil {
		t.Fatalf("AppendReplyMeta: %v", err)
	}
	deleted, _, err := m.DeleteTurnsFrom(ctx, info.ID, reply.ID, true)
	if err != nil {
		t.Fatalf("DeleteTurnsFrom: %v", err)
	}
	if deleted != 1 {
		t.Fatalf("deleted = %d, want 1", deleted)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[0].Text != "first" || turns[1].Text != "second" {
		t.Fatalf("older prompts were swept: %+v", turns)
	}
}

// TestDeleteTurnsFromRange pins range deletion through the tail: one scroll
// notification, discarded drafts, and anchored images removed.
func TestDeleteTurnsFromRange(t *testing.T) {
	t.Parallel()
	m, fs, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	user := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &user, "one"); err != nil {
		t.Fatalf("AppendTurn 1: %v", err)
	}
	if _, err := m.AppendReplyMeta(ctx, info.ID, nil, "reply one", "", "", storage.TurnMeta{GroupID: "g1", Slot: "main"}); err != nil {
		t.Fatalf("AppendReplyMeta 1: %v", err)
	}
	start, err := m.AppendTurn(ctx, info.ID, "user", &user, "two")
	if err != nil {
		t.Fatalf("AppendTurn 2: %v", err)
	}
	tail, err := m.AppendReplyMeta(ctx, info.ID, nil, "reply two", "", "", storage.TurnMeta{GroupID: "g2", Slot: "main"})
	if err != nil {
		t.Fatalf("AppendReplyMeta 2: %v", err)
	}
	imageID, err := store.CreateImage(ctx, info.ID, storage.ImageRecord{
		Position: tail.Position + 1, AnchorTurnID: &tail.ID, Status: "ready", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	if err := m.CreateTurnGroup(ctx, info.ID, "gd", tail.ID, "transient"); err != nil {
		t.Fatalf("CreateTurnGroup: %v", err)
	}
	if _, err := m.CreateDraft(ctx, info.ID, chat.DraftState{
		DraftKey: "group:gd:main", GroupID: "gd", Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user", Variants: []string{"draft"}, Index: 0,
		Position: tail.Position + 2000, Meta: storage.TurnMeta{GroupID: "gd", Slot: "main"},
	}); err != nil {
		t.Fatalf("CreateDraft: %v", err)
	}
	fs.notifies = nil

	deleted, images, err := m.DeleteTurnsFrom(ctx, info.ID, start.ID, true)
	if err != nil {
		t.Fatalf("DeleteTurnsFrom: %v", err)
	}
	if deleted != 2 || images != 1 {
		t.Fatalf("deleted=%d images=%d", deleted, images)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[1].Text != "reply one" {
		t.Fatalf("remaining turns = %+v", turns)
	}
	if groups, err := m.ListDraftGroups(ctx, info.ID); err != nil || len(groups) != 0 {
		t.Fatalf("draft groups = %+v, err=%v", groups, err)
	}
	if _, err := store.GetImage(ctx, info.ID, imageID); err == nil {
		t.Fatal("anchored image still present")
	}
	if len(fs.notifies) != 1 || fs.notifies[0].Kind != scroll.ChangeDeleted || fs.notifies[0].OldestTouched != start.ID {
		t.Fatalf("notify = %+v", fs.notifies)
	}
}
