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
	"chronicles-decree/server/src/apperr"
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

// F1_greeting_append pins the scenario-change append: a story already in
// progress gets the opener at the tail, scroll is told the boundary was
// appended, and exactly one history_patch carries the new row. A greeting is
// not a prompt turn, so no prompt metadata goes stale.
func TestF1GreetingAppend(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hello", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	reply := turnWithText(turns, "first reply")
	if reply.ID == 0 {
		t.Fatalf("reply row missing: %+v", turns)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()
	fs.notifies = nil

	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("switch scenario: %v", err)
	}
	after, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after switch: %v", err)
	}
	greeting := after[len(after)-1]
	if greeting.Origin != "greeting" || !strings.HasPrefix(greeting.Text, "greet one") {
		t.Fatalf("appended greeting = %+v", greeting)
	}
	if greeting.Position != reply.Position+1000 {
		t.Fatalf("greeting position = %v, want %v", greeting.Position, reply.Position+1000)
	}
	var appended, edited int
	for _, notify := range fs.notifies {
		switch notify.Kind {
		case scroll.ChangeAppended:
			if notify.OldestTouched == greeting.ID {
				appended++
			}
		case scroll.ChangeEdited:
			edited++
		}
	}
	if appended != 1 || edited != 0 {
		t.Fatalf("notifications = %+v, want one ChangeAppended and no rewrite", fs.notifies)
	}
	events := drainSync(t, sub.Live)
	if n := historyPatchesFor(events, greeting.ID); n != 1 {
		t.Fatalf("greeting history patches = %d, want exactly one", n)
	}
	patches := 0
	for _, ev := range events {
		if ev.Name == "history_patch" {
			patches++
		}
	}
	if patches != 1 {
		t.Fatalf("history patches = %d, want only the greeting row", patches)
	}
	// Boundary membership: the appended greeting is the newest turn boundary.
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != greeting.ID {
		t.Fatalf("anchor = %d, want the appended greeting %d", snap.CurrentTurn.AnchorID, greeting.ID)
	}
	if stored, err := store.ChatTurnByID(ctx, chatID, reply.ID); err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	} else if stored.Meta.Prompt != nil && stored.Meta.Prompt.Stale {
		t.Fatalf("greeting append marked the reply prompt stale: %+v", stored.Meta.Prompt)
	}
}

// F1_greeting_delete pins the bounded delete: removing a greeting boundary
// deletes only its own turn, keeps later sealed turns, and leaves the greeting
// selection untouched.
func TestF1GreetingDelete(t *testing.T) {
	t.Parallel()
	m, fs, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 || turns[0].Origin != "greeting" {
		t.Fatalf("seeded greeting = %+v", turns)
	}
	greeting := turns[0]
	member := int64(0)
	later, err := m.AppendTurn(ctx, info.ID, "user", &member, "after the greeting")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}

	sub, err := m.SubscribeSync(ctx, info.ID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()
	fs.notifies = nil

	if err := m.DeleteTurn(ctx, info.ID, greeting.ID); err != nil {
		t.Fatalf("DeleteTurn: %v", err)
	}
	remaining, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after delete: %v", err)
	}
	if len(remaining) != 1 || remaining[0].ID != later.ID || remaining[0].Text != "after the greeting" {
		t.Fatalf("delete kept = %+v, want only the later prompt", remaining)
	}
	var deleted bool
	for _, ev := range drainSync(t, sub.Live) {
		if ev.Name != "history_delete" {
			continue
		}
		if data, ok := ev.Data.(chat.SyncEventData); ok && len(data.IDs) == 1 && data.IDs[0] == greeting.ID {
			deleted = true
		}
	}
	if !deleted {
		t.Fatalf("history_delete did not name the greeting row %d", greeting.ID)
	}
	var notified bool
	for _, change := range fs.notifies {
		if change.Kind == scroll.ChangeDeleted && change.OldestTouched == greeting.ID {
			notified = true
		}
	}
	if !notified {
		t.Fatalf("ChangeDeleted missing: %+v", fs.notifies)
	}
	reloaded, err := m.SessionInfo(ctx, info.ID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if reloaded.GreetingIndex == nil || *reloaded.GreetingIndex != 0 {
		t.Fatalf("greeting index = %v, want 0 (delete must not clear it)", reloaded.GreetingIndex)
	}
}

// F1_greeting_index_rewrite pins a variant change: the newest greeting is
// rewritten in place, scroll gets one ChangeEdited, history gets one patch for
// the row, no prompt goes stale, and no variant candidate list is minted.
func TestF1GreetingIndexRewrite(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hello", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("switch scenario: %v", err)
	}
	before, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var greeting storage.ChatTurn
	for _, turn := range before {
		if turn.Origin == "greeting" {
			greeting = turn
		}
	}
	if greeting.ID == 0 {
		t.Fatalf("greeting missing: %+v", before)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()
	fs.notifies = nil

	one := 1
	updated, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{GreetingIndex: &one})
	if err != nil {
		t.Fatalf("select greeting: %v", err)
	}
	after, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after rewrite: %v", err)
	}
	var rewrote storage.ChatTurn
	for _, turn := range after {
		if turn.Origin == "greeting" {
			rewrote = turn
		}
	}
	if rewrote.ID != greeting.ID || rewrote.Position != greeting.Position {
		t.Fatalf("rewrite moved the greeting: %+v -> %+v", greeting, rewrote)
	}
	if rewrote.Text != updated.Greetings[1] {
		t.Fatalf("greeting text = %q, want %q", rewrote.Text, updated.Greetings[1])
	}
	if rewrote.Meta.Edited {
		t.Fatalf("greeting rewrite marked edited: %+v", rewrote.Meta)
	}
	var edited, appended int
	for _, notify := range fs.notifies {
		switch notify.Kind {
		case scroll.ChangeEdited:
			if notify.OldestTouched == greeting.ID {
				edited++
			}
		case scroll.ChangeAppended:
			appended++
		}
	}
	if edited != 1 || appended != 0 {
		t.Fatalf("notifications = %+v, want one ChangeEdited and no append", fs.notifies)
	}
	events := drainSync(t, sub.Live)
	if n := historyPatchesFor(events, greeting.ID); n != 1 {
		t.Fatalf("greeting history patches = %d, want exactly one", n)
	}
	patches := 0
	for _, ev := range events {
		if ev.Name == "history_patch" {
			patches++
		}
	}
	if patches != 1 {
		t.Fatalf("history patches = %d, want only the greeting row", patches)
	}
	// A greeting never enters the prompt as a user turn: the reply stays fresh.
	reply := turnWithText(after, "first reply")
	if stored, err := store.ChatTurnByID(ctx, chatID, reply.ID); err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	} else if stored.Meta.Prompt != nil && stored.Meta.Prompt.Stale {
		t.Fatalf("greeting rewrite marked the reply prompt stale: %+v", stored.Meta.Prompt)
	}
	// Variants are settings, never slot candidates.
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	slot, ok := syncSlotByKey(snap.CurrentTurn.Slots, "greeting")
	if !ok || slot.Committed != greeting.ID || len(slot.Candidates) != 0 {
		t.Fatalf("greeting slot = %+v, want committed %d with no candidates", slot, greeting.ID)
	}
}

// F1_greeting_refused_while_live pins the M-21 greeting guard: a scenario
// change that would append past the live boundary is refused with the job
// named, the settings and greeting row are untouched, and the running job
// survives the refusal.
func TestF1GreetingRefusedWhileLive(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("seed scenario: %v", err)
	}

	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "live prompt", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	waitForCurrentSlot(t, m, chatID, func(slot chat.SyncSlot) bool { return slot.Key == "main" && slot.Committed == 0 })

	noir := "noir"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &noir}); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("live scenario change = %v, want ErrBusy", err)
	}
	settings, err := store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("GetUniverseSettings: %v", err)
	}
	if settings[chat.SettingScenario] != "pokemon" {
		t.Fatalf("refused patch wrote settings: scenario = %q", settings[chat.SettingScenario])
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if greeting := turnWithText(turns, "greet one"); greeting.ID == 0 || greeting.Origin != "greeting" {
		t.Fatalf("greeting row = %+v", greeting)
	}
	if view, ok := m.GetJob(chatID, job.ID); !ok || view.State != chat.JobRunning {
		t.Fatalf("refused patch dropped the job: %+v", view)
	}
	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("job after refusal = %+v", view)
	}
}

// F12_branch pins the mid-turn cut: a branch through the first party row copies
// the greeting and preceding turn, excludes the later party row, remaps parent
// links to the destination ids, and never touches the source.
func TestF12Branch(t *testing.T) {
	t.Parallel()
	m, store, _, chatID := newBranchStack(t)
	ctx := context.Background()
	if _, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, "a new opener", "", "greeting", 1000,
		storage.TurnMeta{Slot: "greeting", Phase: "greeting", OwnerKind: "greeting", System: true}); err != nil {
		t.Fatalf("seed greeting: %v", err)
	}
	member := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &member, "go")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	if _, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, "main reply", "", "", 3000,
		storage.TurnMeta{Slot: "main", Phase: "reply", ReplyToTurnID: prompt.ID, AnchorTurnID: prompt.ID}); err != nil {
		t.Fatalf("seed main: %v", err)
	}
	mira := int64(1)
	firstParty, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", &mira, "Mira reacts", "", "party", 4000,
		storage.TurnMeta{Slot: "party:1", Phase: "party", ReplyToTurnID: prompt.ID})
	if err != nil {
		t.Fatalf("seed first party: %v", err)
	}
	jax := int64(2)
	if _, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", &jax, "Jax reacts", "", "party", 5000,
		storage.TurnMeta{Slot: "party:2", Phase: "party", ReplyToTurnID: prompt.ID}); err != nil {
		t.Fatalf("seed second party: %v", err)
	}

	info, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{TurnID: firstParty.ID, Name: "cut"})
	if err != nil {
		t.Fatalf("BranchSession: %v", err)
	}
	dest, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("branch turns: %v", err)
	}
	if len(dest) != 4 {
		t.Fatalf("branch turns = %+v, want greeting+prompt+main+first party", dest)
	}
	if dest[0].Origin != "greeting" || dest[0].Text != "a new opener" {
		t.Fatalf("greeting not copied: %+v", dest[0])
	}
	if dest[1].Text != "go" || dest[2].Text != "main reply" || dest[3].Text != "Mira reacts" {
		t.Fatalf("branch order = %+v", dest)
	}
	for _, turn := range dest {
		if turn.Text == "Jax reacts" {
			t.Fatalf("later party row copied: %+v", dest)
		}
	}
	// Parent links point at the destination's own prompt row.
	if dest[2].Meta.ReplyToTurnID != dest[1].ID || dest[2].Meta.AnchorTurnID != dest[1].ID {
		t.Fatalf("main meta remap = %+v, want prompt %d", dest[2].Meta, dest[1].ID)
	}
	if dest[3].Meta.ReplyToTurnID != dest[1].ID || dest[3].ParentID != dest[1].ID {
		t.Fatalf("party parent remap = %+v / %d, want prompt %d", dest[3].Meta, dest[3].ParentID, dest[1].ID)
	}
	// The destination derives a shorter tail from its own history, never broken.
	snap, err := m.SyncSnapshot(ctx, info.ID)
	if err != nil {
		t.Fatalf("destination snapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != dest[1].ID {
		t.Fatalf("destination anchor = %d, want its own prompt %d", snap.CurrentTurn.AnchorID, dest[1].ID)
	}
	// The source keeps every row.
	src, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("source turns: %v", err)
	}
	if len(src) != 5 || turnWithText(src, "Jax reacts").ID == 0 {
		t.Fatalf("source mutated: %+v", src)
	}
}

// F12_branch_tie_break pins the (position, id) cutoff: a same-position row with
// a higher id than the target never copies.
func TestF12BranchTieBreak(t *testing.T) {
	t.Parallel()
	m, store, _, chatID := newBranchStack(t)
	ctx := context.Background()
	member := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &member, "prompt")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	target, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, "target", "", "", 2000,
		storage.TurnMeta{Slot: "main", Phase: "reply", ReplyToTurnID: prompt.ID})
	if err != nil {
		t.Fatalf("seed target: %v", err)
	}
	if _, err := store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, "sibling", "", "", 2000,
		storage.TurnMeta{Slot: "main", Phase: "reply", ReplyToTurnID: prompt.ID}); err != nil {
		t.Fatalf("seed sibling: %v", err)
	}

	info, err := m.BranchSession(ctx, chatID, chat.BranchSessionOpts{TurnID: target.ID})
	if err != nil {
		t.Fatalf("BranchSession: %v", err)
	}
	dest, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("branch turns: %v", err)
	}
	if len(dest) != 2 || dest[1].Text != "target" {
		t.Fatalf("tie-break branch = %+v, want prompt+target only", dest)
	}
	if src, err := store.ListChatTurns(ctx, chatID); err != nil {
		t.Fatalf("source turns: %v", err)
	} else if len(src) != 3 {
		t.Fatalf("source turns = %+v, want all three", src)
	}
}

// F25_move pins the older-row move during a live generation: the row reorders
// across a boundary and publishes one history_patch, the job survives (no
// current_turn_closed), the live anchor stays by id, and the blocked stream
// still commits at its reserved position.
func TestF25Move(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user1 := turnWithText(turns, "first")
	reply1 := turnWithText(turns, "first reply")
	if user1.ID == 0 || reply1.ID == 0 {
		t.Fatalf("first turn missing: %+v", turns)
	}

	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "second", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	waitForCurrentSlot(t, m, chatID, func(slot chat.SyncSlot) bool { return slot.Key == "main" && slot.Committed == 0 })
	liveTurns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns live: %v", err)
	}
	user2 := turnWithText(liveTurns, "second")
	if user2.ID == 0 {
		t.Fatalf("live boundary missing: %+v", liveTurns)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	// Move the older reply across the first prompt's boundary. The live range
	// starts at the second prompt, so both edges are before it: allowed.
	if err := m.MoveTurn(ctx, chatID, reply1.ID, user1.ID); err != nil {
		t.Fatalf("MoveTurn older row: %v", err)
	}
	events := drainSync(t, sub.Live)
	for _, ev := range events {
		if ev.Name == "current_turn_closed" {
			t.Fatalf("older move dropped the live turn: %+v", events)
		}
	}
	if n := historyPatchesFor(events, reply1.ID); n != 1 {
		t.Fatalf("moved row history patches = %d, want exactly one", n)
	}
	moved, err := store.ChatTurnByID(ctx, chatID, reply1.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID moved: %v", err)
	}
	if moved.Position >= user1.Position {
		t.Fatalf("moved row position = %v, want before %v", moved.Position, user1.Position)
	}
	if view, ok := m.GetJob(chatID, job.ID); !ok || view.State != chat.JobRunning {
		t.Fatalf("older move dropped the job: %+v", view)
	}
	if snap, err := m.SyncSnapshot(ctx, chatID); err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	} else if snap.CurrentTurn.AnchorID != user2.ID {
		t.Fatalf("live anchor = %d, want %d by id", snap.CurrentTurn.AnchorID, user2.ID)
	}

	// The blocked stream still owns its token: the reply commits at the
	// position reserved when the live boundary was written.
	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("job after move = %+v", view)
	}
	finalTurns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns final: %v", err)
	}
	committed := turnWithText(finalTurns, "blocked reply")
	if committed.ID == 0 {
		t.Fatalf("live token did not commit after the move: %+v", finalTurns)
	}
	if committed.Position != user2.Position+1000 {
		t.Fatalf("committed position = %v, want %v", committed.Position, user2.Position+1000)
	}
}

// F25_move_refused_live pins the M-21 move guard: the live boundary, a
// destination inside the live range, and a move-to-end all refuse with ErrBusy
// while the job keeps running.
func TestF25MoveRefusedLive(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user1 := turnWithText(turns, "first")
	reply1 := turnWithText(turns, "first reply")

	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "second", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	waitForCurrentSlot(t, m, chatID, func(slot chat.SyncSlot) bool { return slot.Key == "main" && slot.Committed == 0 })
	liveTurns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns live: %v", err)
	}
	user2 := turnWithText(liveTurns, "second")

	if err := m.MoveTurn(ctx, chatID, user2.ID, user1.ID); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("move live boundary = %v, want ErrBusy", err)
	}
	if err := m.MoveTurn(ctx, chatID, reply1.ID, user2.ID); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("move before live boundary = %v, want ErrBusy", err)
	}
	if err := m.MoveTurn(ctx, chatID, reply1.ID, 0); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("move to end while live = %v, want ErrBusy", err)
	}
	if view, ok := m.GetJob(chatID, job.ID); !ok || view.State != chat.JobRunning {
		t.Fatalf("refused move dropped the job: %+v", view)
	}
	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("job after refusals = %+v", view)
	}
}

// waitForCurrentSlot polls the snapshot until the current turn exposes a
// matching slot. It proves the boundary row was written and the live token was
// minted while the provider stream is still blocked.
func waitForCurrentSlot(t *testing.T, m *chat.Manager, chatID int64, match func(chat.SyncSlot) bool) chat.ChatSyncSnapshot {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		snap, err := m.SyncSnapshot(context.Background(), chatID)
		if err != nil {
			t.Fatalf("SyncSnapshot: %v", err)
		}
		for _, slot := range snap.CurrentTurn.Slots {
			if match(slot) {
				return snap
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("current turn slot did not appear: %+v", snap.CurrentTurn)
		}
		time.Sleep(10 * time.Millisecond)
	}
}
