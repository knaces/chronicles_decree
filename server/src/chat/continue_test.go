package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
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

// TestContinueFromUserTail pins the post-delete recovery path: when the newest
// turn is a user prompt (a reply was bulk-deleted), Continue generates a reply
// anchored after that prompt instead of rejecting it.
func TestContinueFromUserTail(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &recordingTransport{replies: []string{"recovered reply"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	user := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &user, "orphaned prompt")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "orphaned prompt"},
	}}

	if err := m.Continue(ctx, chatID, prompt.ID, noopEmit); err != nil {
		t.Fatalf("Continue from user tail: %v", err)
	}
	main := draftBySlot(t, m, chatID, "main")
	if len(main.ReplyToTurnIDs) != 1 || main.ReplyToTurnIDs[0] != prompt.ID {
		t.Fatalf("draft reply-to = %v (prompt %d)", main.ReplyToTurnIDs, prompt.ID)
	}
	if main.AnchorTurnID != prompt.ID || main.Variants[0] != "recovered reply" {
		t.Fatalf("draft = %+v", main)
	}
	found := false
	for _, msg := range tr.last {
		if msg.Role == "user" && strings.Contains(msg.Content, "orphaned prompt") {
			found = true
		}
	}
	if !found {
		t.Fatalf("prompt missing from continue context: %+v", tr.last)
	}

	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Text != "recovered reply" {
		t.Fatalf("last turn = %+v", last)
	}
	if last.Position <= prompt.Position {
		t.Fatalf("reply position %v not after prompt %v", last.Position, prompt.Position)
	}
}

// TestStartContinueFromUserTail pins the API path: the continue endpoint's
// job submission must accept the same user tail the pipeline does.
func TestStartContinueFromUserTail(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&recordingTransport{replies: []string{"reply"}}, fakeSecrets{})
	user := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &user, "prompt")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	job, err := m.StartContinue(ctx, chatID, prompt.ID, "")
	if err != nil {
		t.Fatalf("StartContinue: %v", err)
	}
	if job == nil || job.Kind != "continue" || job.TurnID != prompt.ID {
		t.Fatalf("job = %+v", job)
	}
	m.CancelChat(ctx, chatID)
}

// TestContinueUsesSharedMainReplyPipeline pins that Continue and Reply share
// one pipeline: the new group is a transient anchored after the tail, and the
// main draft replies to the tail position.
func TestContinueUsesSharedMainReplyPipeline(t *testing.T) {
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
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "hi"},
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "assistant", Text: "first reply"},
	}}

	if err := m.Continue(ctx, chatID, tail.ID, noopEmit); err != nil {
		t.Fatalf("Continue: %v", err)
	}
	groups, err := m.ListDraftGroups(ctx, chatID)
	if err != nil {
		t.Fatalf("ListDraftGroups: %v", err)
	}
	if len(groups) != 1 {
		t.Fatalf("groups = %+v, want the one continue group", groups)
	}
	group := groups[0]
	if group.State != "transient" || group.AnchorTurnID != tail.ID {
		t.Fatalf("group = %+v (tail %d)", group, tail.ID)
	}
	main := draftBySlot(t, m, chatID, "main")
	if len(main.ReplyToTurnIDs) != 1 || main.ReplyToTurnIDs[0] != tail.ID ||
		main.TargetTurnID != tail.ID || main.AnchorTurnID != tail.ID {
		t.Fatalf("main draft lineage = %+v", main)
	}
	if main.Position <= tail.Position {
		t.Fatalf("main position %.0f should follow tail %.0f", main.Position, tail.Position)
	}
}

// TestContinueReanchorsAfterCommittedGroup pins B-03: when an open group is
// committed first, the new reply anchors after the committed tail instead of
// reusing the pre-commit prompt position.
func TestContinueReanchorsAfterCommittedGroup(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &recordingTransport{replies: []string{"continued reply"}}
	m.SetReplyDeps(tr, fakeSecrets{})

	member := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &member, "hi")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	const groupID = "g-open"
	if err := m.CreateTurnGroup(ctx, chatID, groupID, prompt.ID, "generating"); err != nil {
		t.Fatalf("CreateTurnGroup: %v", err)
	}
	if _, err := m.CreateDraft(ctx, chatID, chat.DraftState{
		GroupID: groupID, Slot: "main", Kind: "reply",
		OwnerKind: "universe", TargetKind: "user",
		Variants: []string{"committed reply"}, Index: 0, Dirty: true,
		Position: prompt.Position + 1000, AnchorTurnID: prompt.ID,
	}); err != nil {
		t.Fatalf("CreateDraft: %v", err)
	}
	fs.payload = scroll.Payload{Blocks: []scroll.Block{
		{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "hi"},
	}}

	if err := m.Continue(ctx, chatID, prompt.ID, noopEmit); err != nil {
		t.Fatalf("Continue: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var committed storage.ChatTurn
	for _, turn := range turns {
		if turn.Text == "committed reply" {
			committed = turn
		}
	}
	if committed.ID == 0 {
		t.Fatal("open group was not committed")
	}
	main := draftBySlot(t, m, chatID, "main")
	if main.Position <= committed.Position {
		t.Fatalf("continued draft position %.0f should follow committed tail %.0f", main.Position, committed.Position)
	}
	if main.AnchorTurnID != committed.ID || main.TargetTurnID != committed.ID {
		t.Fatalf("continued draft anchor/target = %d/%d, want committed tail %d",
			main.AnchorTurnID, main.TargetTurnID, committed.ID)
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
