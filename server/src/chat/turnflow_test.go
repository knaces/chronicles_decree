// D-169 S1 server turn-flow cases. Each test is named for the model flow it
// pins (docs/plans/chat-turn-flow-position.md section 6) and asserts a server
// fact: what was written, in what order, and with which main.
package chat_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// mainPayload returns the request main of the nth recorded scroll pull.
func mainPayload(t *testing.T, fs *fakeScroll, n int) scroll.Main {
	t.Helper()
	if len(fs.pulls) <= n {
		t.Fatalf("scroll pulls = %d, want at least %d", len(fs.pulls), n+1)
	}
	return fs.pulls[n].main
}

// rowsAtPull returns the row count the nth scroll pull observed.
func rowsAtPull(t *testing.T, fs *fakeScroll, n int) int {
	t.Helper()
	if len(fs.pulls) <= n {
		t.Fatalf("scroll pulls = %d, want at least %d", len(fs.pulls), n+1)
	}
	return fs.pulls[n].rows
}

// F2_single_send pins the fixed write order: the payload names the new text and
// is built with no row, the boundary row exists before `start`, and the main
// commits at anchor+1000.
func TestF2SingleSend(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"Hello"}}, fakeSecrets{})

	rowsAtStart := -1
	var anchorAtStart int64
	err := m.Reply(ctx, chatID, "hi", func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventStart {
			turns, err := store.ListChatTurns(ctx, chatID)
			if err != nil {
				t.Fatalf("ListChatTurns at start: %v", err)
			}
			rowsAtStart = len(turns)
			if len(turns) == 1 {
				anchorAtStart = turns[0].ID
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("Reply: %v", err)
	}

	// No row exists while the payload is built; the main is the new text.
	if n := rowsAtPull(t, fs, 0); n != 0 {
		t.Fatalf("rows at payload build = %d, want 0", n)
	}
	if main := mainPayload(t, fs, 0); main.Kind != scroll.MainText || main.Text != "hi" {
		t.Fatalf("payload main = %+v, want MainText hi", main)
	}
	// `start` follows the boundary row.
	if rowsAtStart != 1 {
		t.Fatalf("rows at start = %d, want the boundary row only", rowsAtStart)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 {
		t.Fatalf("turns = %d, want user + reply: %+v", len(turns), turns)
	}
	user, reply := turns[0], turns[1]
	if user.Role != "user" || reply.Role != "assistant" {
		t.Fatalf("roles = %s/%s", user.Role, reply.Role)
	}
	if anchorAtStart != user.ID {
		t.Fatalf("start anchor = %d, want user row %d", anchorAtStart, user.ID)
	}
	if reply.Position != user.Position+1000 {
		t.Fatalf("main position = %v, want %v", reply.Position, user.Position+1000)
	}
	if reply.Meta.Slot != "main" || reply.Meta.Phase != "reply" {
		t.Fatalf("main meta = %+v", reply.Meta)
	}
}

// F2_prior_scope_sealed_on_send pins settlement before the boundary: text a
// stopped stream left in the buffer is committed at its reserved position and
// the next prompt is appended after it, so the new row never lands underneath.
func TestF2PriorScopeSealedOnSend(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()

	// The provider streams text and then blocks; the stop settles the prefix
	// at its reserved position and leaves the turn current (no seal yet).
	stopCtx, cancel := context.WithCancel(ctx)
	tr := &cancelAfterDeltaTransport{text: "partial reply", started: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})
	done := make(chan error, 1)
	go func() { done <- m.Reply(stopCtx, chatID, "first", noopEmit) }()
	<-tr.started
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("stopped reply = %v, want context.Canceled", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[0].Role != "user" || turns[1].Role != "assistant" {
		t.Fatalf("stopped reply rows = %+v, want the user boundary and its prefix", turns)
	}
	first := turns[0]
	if turns[1].Text != "partial reply" || turns[1].Position != first.Position+1000 {
		t.Fatalf("sealed prefix = %+v, want the reserved position %v", turns[1], first.Position+1000)
	}

	m.SetReplyDeps(&fakeTransport{chunks: []string{"second reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "second", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns 2: %v", err)
	}
	if len(turns) != 4 {
		t.Fatalf("turns = %d, want sealed prefix + new turn: %+v", len(turns), turns)
	}
	sealed := turns[1]
	if sealed.Role != "assistant" || sealed.Text != "partial reply" {
		t.Fatalf("sealed prefix = %+v", sealed)
	}
	if sealed.Position != first.Position+1000 {
		t.Fatalf("sealed prefix position = %v, want the reserved %v", sealed.Position, first.Position+1000)
	}
	second := turns[2]
	if second.Role != "user" || second.Text != "second" {
		t.Fatalf("new boundary = %+v", second)
	}
	if second.Position <= sealed.Position {
		t.Fatalf("new prompt landed under the sealed prefix: %v <= %v", second.Position, sealed.Position)
	}
	if turns[3].Position != second.Position+1000 {
		t.Fatalf("new main position = %v, want %v", turns[3].Position, second.Position+1000)
	}
}

// cancelAfterDeltaTransport streams one delta, signals, then blocks until its
// context is cancelled, mimicking a stopped generation that already streamed a
// prefix.
type cancelAfterDeltaTransport struct {
	text    string
	started chan struct{}
}

func (c *cancelAfterDeltaTransport) Stream(ctx context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	if err := onDelta(api.Delta{Text: c.text}); err != nil {
		return "", err
	}
	close(c.started)
	<-ctx.Done()
	return "", ctx.Err()
}

// F3_multi_send pins two sends: the first turn seals on the second, each main
// commits at its own anchor+1000, and no buffer slot holds a user candidate.
func TestF3MultiSend(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&queueTransport{replies: []string{"one", "two"}}, fakeSecrets{})

	for _, text := range []string{"first", "second"} {
		if err := m.Reply(ctx, chatID, text, noopEmit); err != nil {
			t.Fatalf("Reply %s: %v", text, err)
		}
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 4 {
		t.Fatalf("turns = %d, want 2 user + 2 replies: %+v", len(turns), turns)
	}
	for i := 1; i < 4; i++ {
		if want := turns[i-1].Position + 1000; turns[i].Position != want {
			t.Fatalf("turn %d position = %v, want %v", i, turns[i].Position, want)
		}
	}

	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != turns[2].ID {
		t.Fatalf("anchor = %d, want the newest prompt %d", snap.CurrentTurn.AnchorID, turns[2].ID)
	}
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Key == "user" && len(slot.Candidates) != 0 {
			t.Fatalf("user slot holds candidates: %+v", slot)
		}
	}
	if main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main"); !ok || main.Committed != turns[3].ID {
		t.Fatalf("main slot = %+v, want committed %d", main, turns[3].ID)
	}
}

// F4_party_individual pins one row per member at main+seq*1000 in selected
// order, with the main stripped from their prompts.
func TestF4PartyIndividual(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts.", "Jax reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var mainRow, mira, jax storage.ChatTurn
	for _, turn := range turns {
		switch {
		case turn.Meta.Slot == "main":
			mainRow = turn
		case turn.Member != nil && *turn.Member > 0:
			if turn.Text == "Mira reacts." {
				mira = turn
			} else {
				jax = turn
			}
		}
	}
	if mainRow.ID == 0 || mira.ID == 0 || jax.ID == 0 {
		t.Fatalf("party rows missing: %+v", turns)
	}
	if mira.Position != mainRow.Position+1000 || jax.Position != mainRow.Position+2000 {
		t.Fatalf("party positions = %v/%v, want %v/%v",
			mira.Position, jax.Position, mainRow.Position+1000, mainRow.Position+2000)
	}
	// The party pull names the committed primary as its main: the row is
	// stripped from history, so the primary text appears exactly once.
	var partyPull *scrollPull
	for i := range fs.pulls {
		if fs.pulls[i].main.Kind == scroll.MainTurnRefs {
			partyPull = &fs.pulls[i]
			break
		}
	}
	if partyPull == nil {
		t.Fatalf("party pull did not reference the primary: %+v", fs.pulls)
	}
	if len(partyPull.main.TurnIDs) != 1 || partyPull.main.TurnIDs[0] != mainRow.ID {
		t.Fatalf("party main = %+v, want refs [%d]", partyPull.main, mainRow.ID)
	}
}

// F9_continue pins the continuation contract: no strip, a row after the tail,
// meta.phase=continue, and the primary slot intact.
func TestF9Continue(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&queueTransport{replies: []string{"first reply", "continued"}}, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	pullsBefore := len(fs.pulls)
	if err := m.Continue(ctx, chatID, 0, noopEmit); err != nil {
		t.Fatalf("Continue: %v", err)
	}
	if main := mainPayload(t, fs, pullsBefore); main.Kind != scroll.MainContinue {
		t.Fatalf("continue main = %+v, want MainContinue", main)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 3 {
		t.Fatalf("turns = %d, want user + reply + continuation: %+v", len(turns), turns)
	}
	primary, cont := turns[1], turns[2]
	if primary.Text != "first reply" || cont.Text != "continued" {
		t.Fatalf("rows = %q/%q", primary.Text, cont.Text)
	}
	if cont.Position != primary.Position+1000 {
		t.Fatalf("continue position = %v, want %v", cont.Position, primary.Position+1000)
	}
	if cont.Meta.Slot != "main" || cont.Meta.Phase != "continue" {
		t.Fatalf("continue meta = %+v, want slot main phase continue", cont.Meta)
	}
	if cont.Origin != "" {
		t.Fatalf("continue origin = %q, want empty", cont.Origin)
	}
	// The primary row is untouched: continue appends, it never rewrites.
	if primary.Meta.Phase != "reply" || primary.Meta.Slot != "main" {
		t.Fatalf("primary meta changed: %+v", primary.Meta)
	}
}

// F19_no_row_before_dispatch pins that the request is built and dispatched
// before the boundary row exists: the provider sees the prompt while the store
// still holds no row for it.
func TestF19NoRowBeforeDispatch(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})

	done := make(chan error, 1)
	go func() { done <- m.Reply(ctx, chatID, "optimistic echo", noopEmit) }()

	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider stream did not start")
	}
	// The prompt was built without a row and named the text as its main.
	if n := rowsAtPull(t, fs, 0); n != 0 {
		t.Fatalf("rows at payload build = %d, want 0", n)
	}
	if main := mainPayload(t, fs, 0); main.Kind != scroll.MainText || main.Text != "optimistic echo" {
		t.Fatalf("payload main = %+v", main)
	}
	close(tr.release)
	if err := <-done; err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 2 || turns[0].Text != "optimistic echo" {
		t.Fatalf("turns = %+v, want the boundary row then the reply", turns)
	}
}

// F1_greeting_boundary pins that a greeting appended after a user row opens a
// new turn: the snapshot anchors on it, and the next payload keeps it in
// history as a boundary rather than a tail row.
func TestF1GreetingBoundary(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&queueTransport{replies: []string{"first reply", "greeted reply"}}, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	greeting, err := store.AppendChatTurnMeta(ctx, chatID, "assistant", nil,
		"a new opener", "", "greeting",
		storage.TurnMeta{Slot: "greeting", Phase: "greeting", OwnerKind: "greeting", System: true})
	if err != nil {
		t.Fatalf("append greeting: %v", err)
	}

	// A reload derives the scope from history: the appended greeting is the
	// boundary, so the previous turn is closed.
	reloaded := chat.New(store, universe.New(store, ""), api.New(store), &fakeScroll{store: store})
	t.Cleanup(func() { reloaded.Close(context.Background()) })
	snap, err := reloaded.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != greeting.ID {
		t.Fatalf("anchor = %d, want the appended greeting %d", snap.CurrentTurn.AnchorID, greeting.ID)
	}
	greetingSlot, ok := syncSlotByKey(snap.CurrentTurn.Slots, "greeting")
	if !ok || greetingSlot.Committed != greeting.ID {
		t.Fatalf("greeting slot = %+v, want committed %d", greetingSlot, greeting.ID)
	}

	// The next send builds a MainText payload with the greeting in history.
	pullsBefore := len(fs.pulls)
	if err := m.Reply(ctx, chatID, "after", noopEmit); err != nil {
		t.Fatalf("Reply 2: %v", err)
	}
	if main := mainPayload(t, fs, pullsBefore); main.Kind != scroll.MainText {
		t.Fatalf("main after greeting = %+v", main)
	}
	if n := rowsAtPull(t, fs, pullsBefore); n != 3 {
		t.Fatalf("rows at build = %d, want user+reply+greeting", n)
	}
}

// TestF2PromptCarriesMainExactlyOnce asserts the main text reaches the provider
// prompt once: the scene carries the new user text as its main, and a party
// reaction built from the referenced primary row carries that row's text once
// (the row is stripped from history).
func TestF2PromptCarriesMainExactlyOnce(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseIndividual),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{"MAIN-TEXT", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.live = true

	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + party", len(tr.calls))
	}
	if n := countMessageText(tr.calls[0], "go"); n != 1 {
		t.Fatalf("scene carries the prompt %d times, want 1: %s", n, flattenMessages(tr.calls[0]))
	}
	if n := countMessageText(tr.calls[1], "MAIN-TEXT"); n != 1 {
		t.Fatalf("party prompt carries the main %d times, want 1: %s", n, flattenMessages(tr.calls[1]))
	}
}

func countMessageText(msgs []api.Message, text string) int {
	n := 0
	for _, msg := range msgs {
		n += strings.Count(msg.Content, text)
	}
	return n
}

func flattenMessages(msgs []api.Message) string {
	parts := make([]string, 0, len(msgs))
	for _, msg := range msgs {
		parts = append(parts, msg.Role+":"+msg.Content)
	}
	return strings.Join(parts, "\n")
}
