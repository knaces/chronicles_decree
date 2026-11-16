package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// recordingTransport scripts replies and keeps the last request messages.
type recordingTransport struct {
	replies []string
	index   int
	last    []api.Message
}

func (r *recordingTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	msgs []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	r.last = msgs
	text := r.replies[r.index]
	if r.index < len(r.replies)-1 {
		r.index++
	}
	if onDelta != nil {
		if err := onDelta(api.Delta{Text: text}); err != nil {
			return "", err
		}
	}
	return text, nil
}

// TestContinueAppendsAfterTail pins the "new message" regeneration path:
// the tail reply stays in context and the new draft lands after it.
func TestContinueAppendsAfterTail(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &recordingTransport{replies: []string{"first reply", "second reply"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	tail := turns[len(turns)-1]
	if tail.Role != "assistant" {
		t.Fatalf("tail role = %q", tail.Role)
	}
	// The real engine returns the tail reply in the payload; Continue must
	// build prompts without deleting it first (unlike swiping).
	fs.payload = scroll.Payload{
		Blocks: []scroll.Block{
			{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "hi"},
			{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "assistant", Text: "first reply"},
		},
	}

	if err := m.Continue(ctx, chatID, tail.ID, noopEmit); err != nil {
		t.Fatalf("Continue: %v", err)
	}
	found := false
	for _, msg := range tr.last {
		if msg.Role == "assistant" && strings.Contains(msg.Content, "first reply") {
			found = true
		}
	}
	if !found {
		t.Fatalf("continue context missing the tail reply: %+v", tr.last)
	}
	main := draftBySlot(t, m, chatID, "main")
	if main.Kind != "reply" {
		t.Fatalf("draft kind = %q", main.Kind)
	}
	if len(main.ReplyToTurnIDs) != 1 || main.ReplyToTurnIDs[0] != tail.ID {
		t.Fatalf("draft reply-to = %v (tail %d)", main.ReplyToTurnIDs, tail.ID)
	}
	if main.Variants[0] != "second reply" {
		t.Fatalf("draft text = %q", main.Variants[0])
	}

	commitDrafts(t, m, chatID)
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Text != "second reply" {
		t.Fatalf("last turn = %q", last.Text)
	}
	if last.Position <= tail.Position {
		t.Fatalf("continued turn position %v not after %v", last.Position, tail.Position)
	}
}

// TestRegenerateRejectsNonTail pins the tail-only regeneration guard.
func TestRegenerateRejectsNonTail(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"one", "two"}}, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "first", noopEmit); err != nil {
		t.Fatalf("Reply 1: %v", err)
	}
	commitDrafts(t, m, chatID)
	if err := m.Reply(ctx, chatID, "second", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	commitDrafts(t, m, chatID)

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var older int64
	for _, turn := range turns {
		if turn.Role == "assistant" && turn.ID != turns[len(turns)-1].ID {
			older = turn.ID
			break
		}
	}
	if older == 0 {
		t.Fatalf("no older assistant turn in %+v", turns)
	}
	if err := m.RegenerateTurn(ctx, chatID, older, noopEmit); err == nil {
		t.Fatalf("RegenerateTurn accepted a non-tail turn %d", older)
	}
}

// TestMoveToBottomClearsRegenerationLineage pins the reorder rule: a turn
// moved to the tail loses its group linkage so swiping it cannot delete
// siblings that now live elsewhere.
func TestMoveToBottomClearsRegenerationLineage(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	user := int64(0)
	anchor, err := m.AppendTurn(ctx, chatID, "user", &user, "hi")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	first, err := m.AppendReplyMeta(ctx, chatID, nil, "one", "", "", storage.TurnMeta{
		GroupID: "g1", Slot: "main", OwnerKind: "universe", TargetKind: "user",
		ReplyToTurnID: anchor.ID, AnchorTurnID: anchor.ID, Source: "llm",
	})
	if err != nil {
		t.Fatalf("AppendReplyMeta 1: %v", err)
	}
	second, err := m.AppendReplyMeta(ctx, chatID, nil, "two", "", "", storage.TurnMeta{
		GroupID: "g1", Slot: "main", OwnerKind: "universe", TargetKind: "user",
		ReplyToTurnID: anchor.ID, AnchorTurnID: anchor.ID, Source: "llm",
	})
	if err != nil {
		t.Fatalf("AppendReplyMeta 2: %v", err)
	}

	if err := m.MoveTurn(ctx, chatID, first.ID, 0); err != nil {
		t.Fatalf("MoveTurn: %v", err)
	}
	moved, err := store.ChatTurnByID(ctx, chatID, first.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID moved: %v", err)
	}
	if moved.Meta.GroupID != "" || moved.Meta.ReplyToTurnID != 0 || moved.Meta.AnchorTurnID != 0 || len(moved.Meta.ReplyToTurnIDs) != 0 {
		t.Fatalf("moved tail kept lineage: %+v", moved.Meta)
	}
	other, err := store.ChatTurnByID(ctx, chatID, second.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID other: %v", err)
	}
	if other.Meta.GroupID != "g1" {
		t.Fatalf("sibling lineage lost: %+v", other.Meta)
	}
}
