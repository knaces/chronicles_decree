package chat_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// fakeTransport streams a scripted reply and records the request.
type fakeTransport struct {
	chunks    []string
	reasoning []string
	usage     *api.Usage
	gotMsgs   []api.Message
	gotOpts   api.ChatOptions
	gotRC     api.ResolvedConnection
	gotSecret string
}

func (f *fakeTransport) Stream(_ context.Context, rc api.ResolvedConnection, secret string,
	msgs []api.Message, opts api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	f.gotRC = rc
	f.gotSecret = secret
	f.gotMsgs = msgs
	f.gotOpts = opts
	if f.usage != nil {
		if err := onDelta(api.Delta{Usage: f.usage}); err != nil {
			return "", err
		}
	}
	for _, r := range f.reasoning {
		if err := onDelta(api.Delta{Reasoning: r}); err != nil {
			return "", err
		}
	}
	for _, c := range f.chunks {
		if err := onDelta(api.Delta{Text: c}); err != nil {
			return "", err
		}
	}
	return strings.Join(f.chunks, ""), nil
}

// fakeSecrets resolves a fixed secret.
type fakeSecrets struct{}

func (fakeSecrets) Get(context.Context, string) (string, error) { return "sk-test", nil }
func (fakeSecrets) Account(context.Context, string) (string, error) {
	return "testaccount", nil
}

// newReplyStack builds a session with a real api+connection row and a
// fake transport, so the pipeline's connection resolution is real.
func newReplyStack(t *testing.T) (*chat.Manager, *fakeScroll, *storage.Manager, int64) {
	t.Helper()
	m, fs, store := newStack(t)
	ctx := context.Background()

	apis := api.New(store)
	a, err := apis.CreateAPI(ctx, api.API{
		Connection: "https://provider.test/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "test"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Name: "test", APIID: a.ID,
		Config: &api.ConnectionConfig{
			Model:  "test-model",
			Params: map[string]any{api.SectionChat: map[string]any{"temperature": 0.7}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ConnectionID: conn.ID,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	return m, fs, store, info.ID
}

// TestReplyPipeline pins the full flow: user append -> deltas -> done,
// assistant turn saved with stripped text + summary, scroll notified.
func TestReplyPipeline(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	tr := &fakeTransport{
		chunks: []string{"Hello ", "<preplan>LOC: lab</preplan>", "world."},
	}
	m.SetReplyDeps(tr, fakeSecrets{})
	// The scroll payload the engine would return.
	fs.payload = scroll.Payload{
		Blocks: []scroll.Block{
			{Section: scroll.SectionStatic, Source: scroll.SourceCardInstruction, Role: "system", Text: "Narrate vividly."},
			{Section: scroll.SectionScroll, Source: scroll.SourceChatTurn, Role: "user", Text: "previous"},
		},
		TotalTokens: 10,
	}
	fs.notifies = nil

	var events []chat.ReplyEvent
	err := m.Reply(ctx, chatID, "hi", func(ev chat.ReplyEvent) error {
		events = append(events, ev)
		return nil
	})
	if err != nil {
		t.Fatalf("Reply: %v", err)
	}

	// Event order: start, delta*, done.
	if events[0].Kind != chat.ReplyEventStart {
		t.Fatalf("first event = %v", events[0].Kind)
	}
	deltas := 0
	var done *chat.ReplyEvent
	for _, ev := range events {
		if ev.Kind == chat.ReplyEventDelta {
			deltas++
			if strings.Contains(ev.Text, "preplan") || strings.Contains(ev.Text, "LOC:") {
				t.Fatalf("gated preplan streamed: %q", ev.Text)
			}
		}
		if ev.Kind == chat.ReplyEventDone {
			e := ev
			done = &e
		}
	}
	if deltas != 2 || done == nil {
		t.Fatalf("deltas=%d done=%v", deltas, done)
	}

	// Transport received payload-derived messages and the chat options.
	if len(tr.gotMsgs) == 0 || tr.gotMsgs[0].Role != "system" {
		t.Fatalf("messages wrong: %+v", tr.gotMsgs)
	}
	if !tr.gotOpts.Stream || tr.gotOpts.Temperature != 0.7 {
		t.Fatalf("options wrong: %+v", tr.gotOpts)
	}
	if tr.gotSecret != "sk-test" {
		t.Fatalf("secret = %q", tr.gotSecret)
	}

	commitDrafts(t, m, chatID)
	// Persisted turns: user "hi", assistant stripped (no preplan tags),
	// summary holds the block.
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("turns = %d, want 2", len(turns))
	}
	if turns[0].Role != "user" || turns[0].Text != "hi" {
		t.Fatalf("user turn wrong: %+v", turns[0])
	}
	asst := turns[1]
	if asst.Role != "assistant" || asst.Member != nil {
		t.Fatalf("assistant attribution wrong: %+v", asst)
	}
	if strings.Contains(asst.Text, "preplan") {
		t.Fatalf("preplan not stripped: %q", asst.Text)
	}
	if asst.Text != "Hello world." {
		t.Fatalf("assistant text = %q", asst.Text)
	}
	if asst.Summary == nil || *asst.Summary != "LOC: lab" {
		t.Fatalf("summary = %v", asst.Summary)
	}

	// Scroll got the append notification.
	found := false
	for _, n := range fs.notifies {
		if n.Kind == scroll.ChangeAppended {
			found = true
		}
	}
	if !found {
		t.Fatalf("scroll not notified: %+v", fs.notifies)
	}
}

// TestReplyWithoutConnection pins precondition ordering: no user turn
// is orphaned when the chat has no connection.
func TestReplyWithoutConnection(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	m.SetReplyDeps(&fakeTransport{}, fakeSecrets{})

	err = m.Reply(ctx, info.ID, "hi", func(chat.ReplyEvent) error { return nil })
	if err == nil {
		t.Fatal("expected no-connection error")
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 0 {
		t.Fatalf("turns = %d, want none (no orphan user turn)", len(turns))
	}
}

// blockingTransport holds the stream open until released, so a second
// generation for the same target arrives while the first is in flight.
type blockingTransport struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func newBlockingTransport() *blockingTransport {
	return &blockingTransport{started: make(chan struct{}), release: make(chan struct{})}
}

func (b *blockingTransport) Stream(ctx context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	b.once.Do(func() { close(b.started) })
	select {
	case <-b.release:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if err := onDelta(api.Delta{Text: "blocked reply"}); err != nil {
		return "", err
	}
	return "blocked reply", nil
}

// TestReplyGenerationGuard pins the uniqueness rule: a second generation
// for the same chat/connection/origin is rejected with ErrBusy and does
// not append a user turn; different party origins may run concurrently.
func TestReplyGenerationGuard(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})

	firstDone := make(chan error, 1)
	go func() {
		firstDone <- m.Reply(ctx, chatID, "first", noopEmit)
	}()
	<-tr.started

	if err := m.Reply(ctx, chatID, "second", noopEmit); !errors.Is(err, chat.ErrBusy) {
		t.Fatalf("duplicate reply = %v, want ErrBusy", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 || turns[0].Text != "first" {
		t.Fatalf("rejected reply wrote turns: %+v", turns)
	}

	close(tr.release)
	if err := <-firstDone; err != nil {
		t.Fatalf("first reply: %v", err)
	}
	// The guard releases: a follow-up generation succeeds.
	m.SetReplyDeps(&fakeTransport{chunks: []string{"next"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "third", noopEmit); err != nil {
		t.Fatalf("reply after release: %v", err)
	}
}

// TestReplyTransportErrorKeepsUserTurn pins the retry-friendly state:
// a provider failure leaves the user turn saved, assistant absent, and
// an error surfaces (no done event).
func TestReplyTransportErrorKeepsUserTurn(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	// The scroll payload the engine would return (empty is fine here).
	_ = chatID
	failing := &failingTransport{}
	m.SetReplyDeps(failing, fakeSecrets{})

	var sawDone bool
	err := m.Reply(ctx, chatID, "hi", func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventDone {
			sawDone = true
		}
		return nil
	})
	if err == nil {
		t.Fatal("expected transport error")
	}
	if sawDone {
		t.Fatal("done event emitted on failure")
	}
	turns, _ := store.ListChatTurns(ctx, chatID)
	if len(turns) != 1 || turns[0].Role != "user" {
		t.Fatalf("turns = %+v, want only the user turn", turns)
	}
}

type failingTransport struct{}

func (failingTransport) Stream(context.Context, api.ResolvedConnection, string,
	[]api.Message, api.ChatOptions, func(api.Delta) error) (string, error) {
	return "", context.DeadlineExceeded
}

// TestReplyKeepsReasoning pins that provider "thinking" streams as its own
// event, stays out of the visible text, and persists with the committed turn.
func TestReplyKeepsReasoning(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"Hello"}, reasoning: []string{"step one"}}, fakeSecrets{})

	var reasoning strings.Builder
	emit := func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventReasoning {
			reasoning.WriteString(ev.Text)
		}
		return nil
	}
	if err := m.Reply(ctx, chatID, "hi", emit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if reasoning.String() != "step one" {
		t.Fatalf("reasoning events = %q", reasoning.String())
	}
	main := draftBySlot(t, m, chatID, "main")
	if len(main.Reasons) != 1 || main.Reasons[0] != "step one" {
		t.Fatalf("draft reasons = %v", main.Reasons)
	}
	if len(main.Variants) != 1 || main.Variants[0] != "Hello" {
		t.Fatalf("draft text = %v", main.Variants)
	}

	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if got, _ := last.Meta.Extra["reasoning"].(string); got != "step one" {
		t.Fatalf("turn reasoning = %v", last.Meta.Extra["reasoning"])
	}
	if strings.Contains(last.Text, "step one") {
		t.Fatalf("reasoning leaked into the visible text: %q", last.Text)
	}
}

// TestReplyPromptMetadata pins provider usage/timing storage on the draft
// variant and its committed turn, plus stale marking after an edit.
func TestReplyPromptMetadata(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &fakeTransport{
		chunks: []string{"Hello"},
		usage: &api.Usage{
			PromptTokens: 120, CompletionTokens: 5, TotalTokens: 125,
			CacheReadTokens: 40, CacheCreationTokens: 10,
		},
	}
	m.SetReplyDeps(tr, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	main := draftBySlot(t, m, chatID, "main")
	if len(main.Prompts) != 1 || main.Prompts[0] == nil {
		t.Fatalf("draft prompts = %v", main.Prompts)
	}
	prompt := main.Prompts[0]
	if prompt.PromptTokens != 120 || prompt.CompletionTokens != 5 || prompt.TotalTokens != 125 {
		t.Fatalf("draft prompt tokens = %+v", prompt)
	}
	if prompt.CacheReadTokens != 40 || prompt.CacheCreationTokens != 10 {
		t.Fatalf("draft prompt cache = %+v", prompt)
	}
	if prompt.Source != "usage" || prompt.Model != "test-model" {
		t.Fatalf("draft prompt source/model = %+v", prompt)
	}
	if prompt.GeneratedAt == 0 || prompt.FinishedAt < prompt.GeneratedAt {
		t.Fatalf("draft prompt times = generated %d finished %d", prompt.GeneratedAt, prompt.FinishedAt)
	}

	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	last := turns[len(turns)-1]
	if last.Meta.Prompt == nil || last.Meta.Prompt.TotalTokens != 125 {
		t.Fatalf("committed prompt = %+v", last.Meta.Prompt)
	}
	if last.Meta.Prompt.Stale {
		t.Fatal("fresh prompt marked stale")
	}

	if err := m.EditTurn(ctx, chatID, last.ID, "edited reply"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	edited, err := m.GetTurn(ctx, chatID, last.ID)
	if err != nil {
		t.Fatalf("GetTurn: %v", err)
	}
	if edited.Meta.Prompt == nil || !edited.Meta.Prompt.Stale {
		t.Fatalf("edited prompt = %+v, want stale", edited.Meta.Prompt)
	}
}

// TestReplyEmptyProviderReplyFails pins that an empty provider reply is an
// upstream failure, not a silent success with a blank turn (A-02/C-07).
func TestReplyEmptyProviderReplyFails(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"   "}}, fakeSecrets{})

	var sawDone bool
	err := m.Reply(ctx, chatID, "hi", func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventDone {
			sawDone = true
		}
		return nil
	})
	if !errors.Is(err, apperr.ErrUpstream) {
		t.Fatalf("err = %v, want ErrUpstream", err)
	}
	if sawDone {
		t.Fatal("done event emitted for an empty reply")
	}
	turns, _ := store.ListChatTurns(ctx, chatID)
	if len(turns) != 1 || turns[0].Role != "user" {
		t.Fatalf("turns = %+v, want only the user turn", turns)
	}
	groups, _ := m.ListDraftGroups(ctx, chatID)
	if len(groups) != 0 {
		t.Fatalf("groups = %+v, want none", groups)
	}
}

// TestReplySuppressedByActionWritesNoTurn pins the deliberate-suppression path:
// a reply whose visible text is removed by an action is not an error and not a
// blank turn, and it creates no reaction group.
func TestReplySuppressedByActionWritesNoTurn(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"<db>get</db>"}}, fakeSecrets{})

	var sawDone bool
	doneText := "unset"
	err := m.Reply(ctx, chatID, "hi", func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventDone {
			sawDone = true
			doneText = ev.Text
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if !sawDone || doneText != "" {
		t.Fatalf("done = %v text = %q, want an empty done", sawDone, doneText)
	}
	groups, _ := m.ListDraftGroups(ctx, chatID)
	if len(groups) != 0 {
		t.Fatalf("groups = %+v, want none", groups)
	}
	commitDrafts(t, m, chatID)
	turns, _ := store.ListChatTurns(ctx, chatID)
	if len(turns) != 1 || turns[0].Role != "user" {
		t.Fatalf("turns = %+v, want only the user turn", turns)
	}
}

// TestCommitSkipsBlankVariant pins the last-resort invariant: a draft holding
// whitespace-only text never becomes a history row.
func TestCommitSkipsBlankVariant(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	groupID := "g-blank-commit"
	if err := m.CreateTurnGroup(ctx, chatID, groupID, 0, "transient"); err != nil {
		t.Fatalf("CreateTurnGroup: %v", err)
	}
	if _, err := m.CreateDraft(ctx, chatID, chat.DraftState{
		DraftKey: "group:" + groupID + ":main", GroupID: groupID,
		Slot: "main", Kind: "reply", OwnerKind: "universe", TargetKind: "user",
		Position: 1000, Variants: []string{"   "}, Index: 0, Dirty: true,
	}); err != nil {
		t.Fatalf("CreateDraft: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 0 {
		t.Fatalf("turns = %+v, want no blank row", turns)
	}
}

// TestRegenerateRejectsEmptyVariant pins that a regeneration producing nothing
// keeps the existing variants instead of adding a blank one.
func TestRegenerateRejectsEmptyVariant(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, _ := store.ListChatTurns(ctx, chatID)
	if len(turns) < 2 {
		t.Fatalf("turns = %+v, want a committed reply", turns)
	}
	target := turns[len(turns)-1]

	m.SetReplyDeps(&scriptedTransport{replies: []string{"   "}}, fakeSecrets{})
	if err := m.RegenerateTurn(ctx, chatID, target.ID, noopEmit); !errors.Is(err, apperr.ErrUpstream) {
		t.Fatalf("RegenerateTurn err = %v, want ErrUpstream", err)
	}
	main := draftBySlot(t, m, chatID, "main")
	if len(main.Variants) != 1 || main.Variants[0] != "first reply" {
		t.Fatalf("variants = %v, want the original reply only", main.Variants)
	}
}
