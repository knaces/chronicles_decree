package storage_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestAppendTurnParentsDerive pins the write-side parent rules: a greeting is
// a root, a user prompt follows the previous committed row, and a reply uses
// its explicit target.
func TestAppendTurnParentsDerive(t *testing.T) {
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
	greeting, err := store.AppendChatTurnOrigin(ctx, chatID, "assistant", nil, "opening", "", "greeting")
	if err != nil {
		t.Fatalf("greeting: %v", err)
	}
	if greeting.ParentID != 0 || len(greeting.ParentIDs) != 0 {
		t.Fatalf("greeting parent = %d %v, want root", greeting.ParentID, greeting.ParentIDs)
	}
	user, err := store.AppendChatTurn(ctx, chatID, "user", nil, "hello", "")
	if err != nil {
		t.Fatalf("user: %v", err)
	}
	if user.ParentID != greeting.ID {
		t.Fatalf("user parent = %d, want previous row %d", user.ParentID, greeting.ID)
	}
	reply, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", nil, "reply", "", "",
		storage.TurnMeta{ReplyToTurnID: user.ID, AnchorTurnID: user.ID})
	if err != nil {
		t.Fatalf("reply: %v", err)
	}
	if reply.ParentID != user.ID {
		t.Fatalf("reply parent = %d, want %d", reply.ParentID, user.ID)
	}
}

// TestCloneChatBranchRemapsParents pins copy-path identity: a branch must
// remap parent_id and parent_ids to the destination ids, never keep source ids.
func TestCloneChatBranchRemapsParents(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	src, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat src: %v", err)
	}
	dst, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat dst: %v", err)
	}
	filler, err := store.AppendChatTurn(ctx, src, "assistant", nil, "filler", "")
	if err != nil {
		t.Fatalf("filler: %v", err)
	}
	if err := store.DeleteChatTurn(ctx, src, filler.ID); err != nil {
		t.Fatalf("delete filler: %v", err)
	}
	user, err := store.AppendChatTurn(ctx, src, "user", nil, "hello", "")
	if err != nil {
		t.Fatalf("user: %v", err)
	}
	grouped, err := store.AppendChatTurnMeta(ctx, src, "assistant", nil, "react", "", "",
		storage.TurnMeta{ReplyToTurnID: user.ID, ReplyToTurnIDs: []int64{user.ID}})
	if err != nil {
		t.Fatalf("grouped: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, src)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	result, err := store.CloneChatBranch(ctx, src, dst, storage.BranchClone{Turns: turns}, nil)
	if err != nil {
		t.Fatalf("CloneChatBranch: %v", err)
	}
	if len(result.Turns) != 2 {
		t.Fatalf("copied turns = %d, want 2", len(result.Turns))
	}
	copiedUser, copiedGrouped := result.Turns[0], result.Turns[1]
	if copiedUser.ID == user.ID || copiedGrouped.ID == grouped.ID {
		t.Fatalf("branch kept source ids: %+v", result.Turns)
	}
	if copiedGrouped.ParentID != copiedUser.ID {
		t.Fatalf("grouped parent = %d, want copied user %d", copiedGrouped.ParentID, copiedUser.ID)
	}
	if len(copiedGrouped.ParentIDs) != 0 {
		t.Fatalf("single-parent parent_ids = %v, want empty", copiedGrouped.ParentIDs)
	}
}
