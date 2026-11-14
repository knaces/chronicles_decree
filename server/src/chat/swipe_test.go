package chat_test

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
)

// scriptedTransport streams a different reply per call.
type scriptedTransport struct {
	replies []string
	n       int
}

func (s *scriptedTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(string) error) (string, error) {
	text := s.replies[s.n%len(s.replies)]
	s.n++
	if err := onDelta(text); err != nil {
		return "", err
	}
	return text, nil
}

func noopEmit(chat.ReplyEvent) error { return nil }

// TestSwipeLifecycle pins regenerate -> select -> commit.
func TestSwipeLifecycle(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SwipeTimeout = 5 * time.Second // no autosave during the test
	tr := &scriptedTransport{replies: []string{
		"first reply <preplan>LOC: a</preplan>",
		"second reply",
		"third reply",
	}}
	m.SetReplyDeps(tr, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.Regenerate(ctx, chatID, noopEmit); err != nil {
		t.Fatalf("Regenerate: %v", err)
	}

	// The committed reply moved into the variant mirror and its row is
	// gone: chatlog ends at the user prompt.
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 || turns[0].Role != "user" {
		t.Fatalf("turns = %+v, want only the user turn", turns)
	}
	state, ok := m.SwipeView(chatID)
	if !ok || state.Total != 2 || state.Index != 1 {
		t.Fatalf("swipe state = %+v, ok=%v", state, ok)
	}
	if state.Variants[0] != "first reply" || state.Variants[1] != "second reply" {
		t.Fatalf("variants = %v", state.Variants)
	}

	// Select the original variant, then commit.
	selected, err := m.SelectSwipe(chatID, 0)
	if err != nil {
		t.Fatalf("SelectSwipe: %v", err)
	}
	if selected.Index != 0 {
		t.Fatalf("selected index = %d", selected.Index)
	}
	if err := m.CommitSwipe(ctx, chatID); err != nil {
		t.Fatalf("CommitSwipe: %v", err)
	}
	if _, ok := m.SwipeView(chatID); ok {
		t.Fatal("swipe state should be cleared after commit")
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[1].Role != "assistant" || turns[1].Text != "first reply" {
		t.Fatalf("committed turns = %+v", turns)
	}
	if turns[1].Summary == nil || *turns[1].Summary != "LOC: a" {
		t.Fatalf("committed summary = %v", turns[1].Summary)
	}

	// A second regeneration appends another variant.
	if err := m.Regenerate(ctx, chatID, noopEmit); err != nil {
		t.Fatalf("Regenerate 2: %v", err)
	}
	state, ok = m.SwipeView(chatID)
	if !ok || state.Total != 2 {
		t.Fatalf("after second regen: %+v ok=%v", state, ok)
	}
}

// TestSwipeCommitOnPrompt pins that a new prompt commits pending swipes.
func TestSwipeCommitOnPrompt(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SwipeTimeout = 5 * time.Second
	tr := &scriptedTransport{replies: []string{"reply one", "reply two", "reply three"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "first", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.Regenerate(ctx, chatID, noopEmit); err != nil {
		t.Fatalf("Regenerate: %v", err)
	}
	// New prompt: commits variant[1] ("reply two"), then appends user
	// turn and a new assistant reply ("reply three").
	if err := m.Reply(ctx, chatID, "second", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 4 {
		t.Fatalf("turns = %d, want 4: %+v", len(turns), turns)
	}
	if turns[1].Text != "reply two" || turns[3].Text != "reply three" {
		t.Fatalf("commit order wrong: %+v", turns)
	}
}

// TestSwipeAutosave pins the timer commit.
func TestSwipeAutosave(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SwipeTimeout = 40 * time.Millisecond
	tr := &scriptedTransport{replies: []string{"kept", "variant"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.Regenerate(ctx, chatID, noopEmit); err != nil {
		t.Fatalf("Regenerate: %v", err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for {
		turns, err := store.ListChatTurns(ctx, chatID)
		if err != nil {
			t.Fatalf("ListChatTurns: %v", err)
		}
		if len(turns) == 2 && turns[1].Role == "assistant" {
			// The timer appends the selected turn before deleting the
			// swipe row, so poll again instead of racing the teardown.
			if _, ok := m.SwipeView(chatID); !ok {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("autosave did not commit: %+v", turns)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// TestSwipeInvalidation pins commit-before-mutation: editing the anchor
// first commits the selected variant (no lost reply), then clears the
// swipe state.
func TestSwipeInvalidation(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SwipeTimeout = 5 * time.Second
	tr := &scriptedTransport{replies: []string{"reply", "variant"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.Regenerate(ctx, chatID, noopEmit); err != nil {
		t.Fatalf("Regenerate: %v", err)
	}
	turns, _ := store.ListChatTurns(ctx, chatID)
	anchor := turns[0].ID

	if err := m.EditTurn(ctx, chatID, anchor, "edited prompt"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	if _, ok := m.SwipeView(chatID); ok {
		t.Fatal("editing the anchor should clear swipe state")
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[1].Role != "assistant" || turns[1].Text != "variant" {
		t.Fatalf("selected variant not committed before edit: %+v", turns)
	}
}

// TestSwipeDurableAcrossRestart pins the per-chat swipe table: variant
// arrays survive a manager restart (server reboot) and can still be
// committed.
func TestSwipeDurableAcrossRestart(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SwipeTimeout = 5 * time.Second
	m.SetReplyDeps(&scriptedTransport{replies: []string{"durable one", "durable two"}}, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if err := m.Regenerate(ctx, chatID, noopEmit); err != nil {
		t.Fatalf("Regenerate: %v", err)
	}
	if _, err := m.SelectSwipe(chatID, 0); err != nil {
		t.Fatalf("SelectSwipe: %v", err)
	}

	// A fresh manager over the same storage must hydrate the state.
	restarted := chat.New(store, nil, api.New(store), &fakeScroll{})
	restarted.SwipeTimeout = 5 * time.Second
	states, err := restarted.ListSwipeStates(ctx, chatID)
	if err != nil {
		t.Fatalf("ListSwipeStates: %v", err)
	}
	if len(states) != 1 {
		t.Fatalf("states = %+v, want one member", states)
	}
	if states[0].Total != 2 || states[0].Index != 0 || !states[0].Dirty {
		t.Fatalf("hydrated state = %+v", states[0])
	}
	if states[0].Variants[0] != "durable one" || states[0].Variants[1] != "durable two" {
		t.Fatalf("hydrated variants = %v", states[0].Variants)
	}

	if err := restarted.CommitSwipe(ctx, chatID); err != nil {
		t.Fatalf("CommitSwipe after restart: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[1].Text != "durable one" {
		t.Fatalf("committed turns = %+v", turns)
	}
	if left, err := restarted.ListSwipeStates(ctx, chatID); err != nil || len(left) != 0 {
		t.Fatalf("states after commit = %+v, err=%v", left, err)
	}
}

// TestSwipeNeedsAssistant pins the regenerate precondition.
func TestSwipeNeedsAssistant(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"x"}}, fakeSecrets{})
	if err := m.Regenerate(ctx, chatID, noopEmit); err == nil {
		t.Fatal("regenerate with no assistant reply should fail")
	}
}
