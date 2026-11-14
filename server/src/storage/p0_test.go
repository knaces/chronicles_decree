package storage_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestAppendTurnWithGreetingAtomic pins the greeting + prompt insert in
// one transaction: the greeting lands only on an empty log.
func TestAppendTurnWithGreetingAtomic(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}

	member := int64(0)
	greeting := "greet one"
	if _, err := store.AppendTurnWithGreeting(ctx, chatID, "user", &member, "hello", &greeting); err != nil {
		t.Fatalf("AppendTurnWithGreeting: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("turns = %d, want greeting + user", len(turns))
	}
	if turns[0].Role != "assistant" || turns[0].Member != nil || turns[0].Text != "greet one" {
		t.Fatalf("greeting = %+v", turns[0])
	}
	if turns[1].Role != "user" || turns[1].Text != "hello" {
		t.Fatalf("user turn = %+v", turns[1])
	}

	// A later append must not materialize a second greeting.
	greeting2 := "greet two"
	if _, err := store.AppendTurnWithGreeting(ctx, chatID, "user", &member, "again", &greeting2); err != nil {
		t.Fatalf("second append: %v", err)
	}
	turns, _ = store.ListChatTurns(ctx, chatID)
	if len(turns) != 3 {
		t.Fatalf("turns after second append = %d, want 3", len(turns))
	}
	for _, turn := range turns {
		if turn.Text == "greet two" {
			t.Fatalf("second greeting materialized: %+v", turns)
		}
	}
}

// TestCommitSwipeReplyAtomic pins that promoting a variant inserts the
// reply and drops the swipe row together.
func TestCommitSwipeReplyAtomic(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	member := int64(0)
	if _, err := store.AppendChatTurn(ctx, chatID, "user", &member, "hi", ""); err != nil {
		t.Fatalf("AppendChatTurn: %v", err)
	}
	if err := store.PutSwipe(ctx, chatID, storage.SwipeRecord{
		Member: 0, Variants: `[{"text":"variant"}]`, Selected: 0, Dirty: true,
	}); err != nil {
		t.Fatalf("PutSwipe: %v", err)
	}

	turn, err := store.CommitSwipeReply(ctx, chatID, 0, "variant", "", "")
	if err != nil {
		t.Fatalf("CommitSwipeReply: %v", err)
	}
	if turn.Role != "assistant" || turn.Member != nil || turn.Text != "variant" {
		t.Fatalf("committed turn = %+v", turn)
	}
	if _, err := store.GetSwipe(ctx, chatID, 0); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("swipe row survived commit: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil || len(turns) != 2 {
		t.Fatalf("turns = %+v, err=%v", turns, err)
	}
}

// TestSetUniverseSettingsBatch pins the multi-key settings write.
func TestSetUniverseSettingsBatch(t *testing.T) {
	t.Parallel()
	store := newManager(t)
	ctx := context.Background()
	chatID, err := store.CreateChat(ctx)
	if err != nil {
		t.Fatalf("CreateChat: %v", err)
	}
	if err := store.SetUniverseSettings(ctx, chatID, map[string]string{
		"a": "1", "b": "2",
	}); err != nil {
		t.Fatalf("SetUniverseSettings: %v", err)
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("GetUniverseSettings: %v", err)
	}
	if settings["a"] != "1" || settings["b"] != "2" {
		t.Fatalf("settings = %+v", settings)
	}
}
