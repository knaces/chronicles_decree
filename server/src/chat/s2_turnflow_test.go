package chat_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// stopTransport streams a prefix, signals, then blocks until its context is
// cancelled: a stop mid-stream.
type stopTransport struct {
	chunks  []string
	started chan struct{}
}

func (s *stopTransport) Stream(ctx context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	for _, chunk := range s.chunks {
		if err := onDelta(api.Delta{Text: chunk}); err != nil {
			return "", err
		}
	}
	close(s.started)
	<-ctx.Done()
	return "", ctx.Err()
}

// scriptedCall is one transport invocation: text then error.
type scriptedCall struct {
	text string
	err  error
}

// scriptedCallTransport returns one scripted (text, error) per provider call.
type scriptedCallTransport struct {
	mu    sync.Mutex
	calls []scriptedCall
	index int
}

func (s *scriptedCallTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	s.mu.Lock()
	call := scriptedCall{}
	if s.index < len(s.calls) {
		call = s.calls[s.index]
		s.index++
	}
	s.mu.Unlock()
	if call.text != "" {
		if err := onDelta(api.Delta{Text: call.text}); err != nil {
			return "", err
		}
	}
	if call.err != nil {
		return "", call.err
	}
	return call.text, nil
}

// holdSecondTransport completes its first provider call and holds the second
// open, so the main reply is already committed while a party stage streams.
type holdSecondTransport struct {
	mu      sync.Mutex
	calls   int
	once    sync.Once
	started chan struct{}
	release chan struct{}
}

func newHoldSecondTransport() *holdSecondTransport {
	return &holdSecondTransport{started: make(chan struct{}), release: make(chan struct{})}
}

func (h *holdSecondTransport) Stream(ctx context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	h.mu.Lock()
	h.calls++
	call := h.calls
	h.mu.Unlock()
	if call == 1 {
		if err := onDelta(api.Delta{Text: "first reply"}); err != nil {
			return "", err
		}
		return "first reply", nil
	}
	h.once.Do(func() { close(h.started) })
	select {
	case <-h.release:
	case <-ctx.Done():
		return "", ctx.Err()
	}
	if err := onDelta(api.Delta{Text: "held reply"}); err != nil {
		return "", err
	}
	return "held reply", nil
}

// drainSync reads queued sync events until the stream has been idle; the reply
// pipeline publishes everything synchronously before it returns.
func drainSync(t *testing.T, live <-chan chat.SyncEvent) []chat.SyncEvent {
	t.Helper()
	var out []chat.SyncEvent
	idle := time.NewTimer(150 * time.Millisecond)
	defer idle.Stop()
	for {
		select {
		case ev, open := <-live:
			if !open {
				return out
			}
			out = append(out, ev)
			if !idle.Stop() {
				select {
				case <-idle.C:
				default:
				}
			}
			idle.Reset(150 * time.Millisecond)
		case <-idle.C:
			return out
		}
	}
}

// slotEvents groups the terminal-relevant events by slot key.
func slotEvents(events []chat.SyncEvent) map[string]map[string]int {
	out := map[string]map[string]int{}
	for _, ev := range events {
		data, ok := ev.Data.(chat.SyncEventData)
		if !ok || data.Slot == "" {
			continue
		}
		switch ev.Name {
		case "slot_start", "slot_complete", "slot_remove", "slot_error":
			if out[data.Slot] == nil {
				out[data.Slot] = map[string]int{}
			}
			out[data.Slot][ev.Name]++
		}
	}
	return out
}

// assertSlotErrorOrder pins that any slot_error precedes the slot_remove for
// the same slot.
func assertSlotErrorOrder(t *testing.T, events []chat.SyncEvent) {
	t.Helper()
	errorAt := map[string]int{}
	removeAt := map[string]int{}
	for i, ev := range events {
		data, ok := ev.Data.(chat.SyncEventData)
		if !ok {
			continue
		}
		switch ev.Name {
		case "slot_error":
			errorAt[data.Slot] = i
		case "slot_remove":
			removeAt[data.Slot] = i
		}
	}
	for slot, at := range errorAt {
		removed, ok := removeAt[slot]
		if !ok {
			t.Fatalf("slot_error for %q without a slot_remove", slot)
		}
		if at > removed {
			t.Fatalf("slot_error for %q published after its slot_remove", slot)
		}
	}
}

// TestF10Stop pins F10 stop: the streamed prefix commits at the main reserved
// position, the turn stays current with its candidate, and no stop marker or
// closed-turn event exists.
func TestF10Stop(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &stopTransport{chunks: []string{"First ", "part"}, started: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	job, err := m.StartReply(ctx, chatID, "go", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider stream did not start")
	}
	if !m.CancelJob(chatID, job.ID) {
		t.Fatal("CancelJob refused")
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobCancelled {
		t.Fatalf("job = %+v, want cancelled", view)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user := turnWithRole(turns, "user")
	reply := turnWithText(turns, "First part")
	if user.ID == 0 || reply.ID == 0 || len(turns) != 2 {
		t.Fatalf("turns = %+v, want the user boundary and the stopped prefix", turns)
	}
	if reply.Position != user.Position+1000 {
		t.Fatalf("stopped reply position = %v, want %v", reply.Position, user.Position+1000)
	}
	if reply.Meta.Extra != nil {
		if _, ok := reply.Meta.Extra["stopped"]; ok {
			t.Fatalf("stop marker persisted: %+v", reply.Meta.Extra)
		}
	}

	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || main.Pending || main.Committed != reply.ID {
		t.Fatalf("main slot = %+v, want committed %d and not pending", main, reply.ID)
	}
	if len(main.Candidates) == 0 || main.Candidates[0].Text != "First part" {
		t.Fatalf("candidates not retained: %+v", main.Candidates)
	}

	events := drainSync(t, sub.Live)
	bySlot := slotEvents(events)
	if bySlot["main"]["slot_complete"] != 1 || bySlot["main"]["slot_remove"] != 0 {
		t.Fatalf("main terminals = %+v, want one slot_complete", bySlot["main"])
	}
	sawFinal := false
	for _, ev := range events {
		if ev.Name == "current_turn_closed" {
			t.Fatal("stop closed the turn")
		}
		if ev.Name == "slot_final" {
			if data, ok := ev.Data.(chat.SyncEventData); ok && data.Slot == "main" && data.Final {
				sawFinal = true
			}
		}
	}
	if !sawFinal {
		t.Fatal("no slot_final for the stopped prefix")
	}
}

// TestF10Failure pins F10 failure: a provider error writes no assistant row,
// keeps the user boundary, and terminates the main slot with slot_error then
// slot_remove.
func TestF10Failure(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	// One attempt: the provider failure is terminal for this test instead of
	// walking the network-retry ladder.
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"generation": map[string]any{"adaptive": map[string]any{"max_attempts": 1}},
	}}); err != nil {
		t.Fatalf("user: %v", err)
	}
	m.SetCharacterDeps(nil, users)
	m.SetReplyDeps(failingTransport{}, fakeSecrets{})

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	job, err := m.StartReply(ctx, chatID, "hi", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobError {
		t.Fatalf("job = %+v, want error", view)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 1 || turns[0].Role != "user" || turns[0].ID == 0 {
		t.Fatalf("turns = %+v, want only the intact user boundary", turns)
	}

	events := drainSync(t, sub.Live)
	assertSlotErrorOrder(t, events)
	bySlot := slotEvents(events)
	if bySlot["main"]["slot_start"] != 1 {
		t.Fatalf("main starts = %+v", bySlot["main"])
	}
	if bySlot["main"]["slot_error"] != 1 || bySlot["main"]["slot_remove"] != 1 {
		t.Fatalf("main terminals = %+v, want slot_error then slot_remove", bySlot["main"])
	}
	if bySlot["main"]["slot_complete"] != 0 {
		t.Fatalf("failed slot completed: %+v", bySlot["main"])
	}
}

// TestF10PartyError pins C-1: grouped output without any <turn> block commits
// its raw text as one generic party row under party:group, ends the job error
// naming the parse failure, keeps the main prefix at its reserved position, and
// leaves no dangling slot_start.
func TestF10PartyError(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	raw := "The room falls silent; nobody answers in character."
	m.SetReplyDeps(&queueTransport{replies: []string{"Main reply.", raw}}, fakeSecrets{})
	fs.payload = partyPayload()

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	job, err := m.StartReply(ctx, chatID, "go", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	view := waitJob(t, m, chatID, job.ID)
	if view.State != chat.JobError {
		t.Fatalf("job = %+v, want error for the parse failure", view)
	}
	if view.Code != apperr.CodeUpstream {
		t.Fatalf("job code = %q, want upstream", view.Code)
	}
	if !strings.Contains(view.Error, "did not parse") {
		t.Fatalf("job error %q does not name the parse failure", view.Error)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user := turnWithRole(turns, "user")
	mainRow := turnWithText(turns, "Main reply.")
	if mainRow.ID == 0 || user.ID == 0 || mainRow.Position != user.Position+1000 {
		t.Fatalf("main prefix = %+v/%+v, want it committed at the reserved position", user, mainRow)
	}
	var group *storage.ChatTurn
	memberRows := 0
	for i := range turns {
		turn := turns[i]
		if turn.Member != nil && *turn.Member > 0 {
			memberRows++
		}
		if turn.Meta.Slot == "party:group" {
			group = &turns[i]
		}
	}
	if memberRows != 0 {
		t.Fatalf("fabricated %d member rows for a malformed grouped reply", memberRows)
	}
	if group == nil || group.Origin != "party" || group.Text != raw {
		t.Fatalf("group row = %+v, want the raw text under origin=party", group)
	}

	events := drainSync(t, sub.Live)
	assertSlotErrorOrder(t, events)
	bySlot := slotEvents(events)
	if bySlot["party:group"]["slot_complete"] != 1 || bySlot["party:group"]["slot_remove"] != 0 {
		t.Fatalf("party:group terminals = %+v, want one slot_complete", bySlot["party:group"])
	}
	for slot, counts := range bySlot {
		if counts["slot_start"] > 0 && counts["slot_complete"]+counts["slot_remove"] != 1 {
			t.Fatalf("slot %q has a dangling slot_start: %+v", slot, counts)
		}
		if slot == "party:group" || !strings.HasPrefix(slot, "party:") {
			continue
		}
		if counts["slot_remove"] != 1 || counts["slot_complete"] != 0 {
			t.Fatalf("member slot %q terminals = %+v, want one slot_remove", slot, counts)
		}
	}
}

// TestF13SwipeDebounce pins F13 debounce: two selections publish two
// slot_select events immediately, write nothing until the debounce fires, then
// write once with the last selection. S3 seeds the buffer because a fresh row
// starts at 1/1.
func TestF13SwipeDebounce(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"First reply."}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	original := turnWithText(turns, "First reply.")
	if ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "Second reply.", "Third reply."); len(ids) != 2 {
		t.Fatalf("seeded candidates = %v", ids)
	}

	next, restore := chat.CaptureSelectionTimersForTest(m)
	defer restore()

	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || len(main.Candidates) != 3 {
		t.Fatalf("swipe candidates = %+v", main)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", main.Candidates[0].ID); err != nil {
		t.Fatalf("select first: %v", err)
	}
	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", main.Candidates[1].ID); err != nil {
		t.Fatalf("select second: %v", err)
	}
	events := drainSync(t, sub.Live)
	selects, patches := 0, 0
	for _, ev := range events {
		switch ev.Name {
		case "slot_select":
			selects++
		case "history_patch":
			patches++
		}
	}
	if selects != 2 {
		t.Fatalf("slot_select events = %d, want 2 immediate annotations", selects)
	}
	if patches != 0 {
		t.Fatalf("history_patch before the debounce fired: %d", patches)
	}

	flush := next()
	if flush == nil {
		t.Fatal("no debounced write was scheduled")
	}
	flush()

	events = drainSync(t, sub.Live)
	patches = 0
	for _, ev := range events {
		if ev.Name == "history_patch" {
			patches++
		}
	}
	if patches != 1 {
		t.Fatalf("history_patch events = %d, want exactly one coalesced write", patches)
	}
	stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "Second reply." {
		t.Fatalf("flushed text = %q, want the last selection", stored.Text)
	}
}

// TestChatSyncSlotTerminal pins the terminal invariant across failure points:
// every slot_start key ends in exactly one slot_complete xor slot_remove, and a
// slot_error always precedes its slot_remove.
func TestChatSyncSlotTerminal(t *testing.T) {
	t.Parallel()
	setupParty := func(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64, names []string, party, universe string) {
		addPartyMembers(t, m, store, chatID, names...)
		if _, err := m.UpdateSettings(context.Background(), chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
			PartyResponse:    strPtr(party),
			UniverseResponse: strPtr(universe),
		}}); err != nil {
			t.Fatalf("settings: %v", err)
		}
	}
	cases := []struct {
		name  string
		setup func(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64)
		calls []scriptedCall
	}{
		{
			name:  "main stream error",
			calls: []scriptedCall{{err: context.DeadlineExceeded}},
		},
		{
			name:  "blank reply",
			calls: []scriptedCall{{text: "   "}},
		},
		{
			name: "party member error",
			setup: func(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64) {
				setupParty(t, m, store, chatID, []string{"Mira", "Jax"},
					chat.PartyResponseIndividual, chat.UniverseResponseUser)
			},
			calls: []scriptedCall{
				{text: "Main reply."},
				{err: context.DeadlineExceeded},
				{text: "Jax reacts."},
			},
		},
		{
			name: "party group stream error",
			setup: func(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64) {
				setupParty(t, m, store, chatID, []string{"Mira", "Jax"},
					chat.PartyResponseGrouped, chat.UniverseResponseUser)
			},
			calls: []scriptedCall{
				{text: "Main reply."},
				{err: context.DeadlineExceeded},
			},
		},
		{
			name: "universe error",
			setup: func(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64) {
				setupParty(t, m, store, chatID, []string{"Mira"},
					chat.PartyResponseIndividual, chat.UniverseResponseGrouped)
			},
			calls: []scriptedCall{
				{text: "Main reply."},
				{text: "Mira reacts."},
				{err: context.DeadlineExceeded},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			m, fs, store, chatID := newReplyStack(t)
			ctx := context.Background()
			if tc.setup != nil {
				tc.setup(t, m, store, chatID)
			}
			fs.payload = partyPayload()
			m.SetReplyDeps(&scriptedCallTransport{calls: tc.calls}, fakeSecrets{})

			sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
			if err != nil {
				t.Fatalf("SubscribeSync: %v", err)
			}
			defer sub.Close()

			_ = m.Reply(ctx, chatID, "go", noopEmit)
			events := drainSync(t, sub.Live)
			bySlot := slotEvents(events)
			if len(bySlot) == 0 {
				t.Fatal("no slot events observed")
			}
			for slot, counts := range bySlot {
				if counts["slot_start"] == 0 {
					continue
				}
				terminals := counts["slot_complete"] + counts["slot_remove"]
				if terminals != 1 {
					t.Fatalf("slot %q terminals = %+v, want exactly one", slot, counts)
				}
			}
			assertSlotErrorOrder(t, events)
			// A failed main never commits a blank row.
			turns, _ := store.ListChatTurns(ctx, chatID)
			for _, turn := range turns {
				if turn.Role == "assistant" && strings.TrimSpace(turn.Text) == "" {
					t.Fatalf("blank assistant row written: %+v", turn)
				}
			}
		})
	}
}

// TestJobTextAdmissionGuard pins S2 admission: a second text job in the same
// chat is refused with ErrBusy and builds no payload or row.
func TestJobTextAdmissionGuard(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	cont, err := m.StartContinue(ctx, chatID, 0, "")
	if err != nil {
		t.Fatalf("StartContinue: %v", err)
	}
	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("continue stream did not start")
	}

	before, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	pulls := len(fs.pulls)
	if _, err := m.StartReply(ctx, chatID, "blocked", ""); !errors.Is(err, chat.ErrBusy) {
		t.Fatalf("StartReply while continue is live = %v, want ErrBusy", err)
	}
	if len(fs.pulls) != pulls {
		t.Fatalf("refused reply built a payload (%d -> %d pulls)", pulls, len(fs.pulls))
	}
	after, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after: %v", err)
	}
	if len(after) != len(before) {
		t.Fatalf("refused reply wrote rows: before=%d after=%d", len(before), len(after))
	}

	close(tr.release)
	if view := waitJob(t, m, chatID, cont.ID); view.State != chat.JobDone {
		t.Fatalf("continue job = %+v, want done", view)
	}
}

// TestTurnFlowEditRefusedDuringGeneration pins M-21: while a text job is live,
// an edit at or after the live boundary is refused naming the job, and a row
// committed before that boundary stays deletable.
func TestTurnFlowEditRefusedDuringGeneration(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"older reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	older := turnWithText(turns, "older reply")
	if older.ID == 0 {
		t.Fatalf("committed older reply missing: %+v", turns)
	}

	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "live prompt", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	// The live boundary is the user row written after dispatch; wait for it so
	// the covered range is unambiguous.
	var boundary storage.ChatTurn
	deadline := time.Now().Add(5 * time.Second)
	for boundary.ID == 0 {
		if time.Now().After(deadline) {
			t.Fatal("live boundary row was never written")
		}
		turns, err = store.ListChatTurns(ctx, chatID)
		if err != nil {
			t.Fatalf("ListChatTurns: %v", err)
		}
		boundary = turnWithText(turns, "live prompt")
		if boundary.ID == 0 {
			time.Sleep(5 * time.Millisecond)
		}
	}

	err = m.EditTurn(ctx, chatID, boundary.ID, "sneaky edit")
	if !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("edit at the live boundary = %v, want ErrBusy", err)
	}
	if !strings.Contains(err.Error(), job.Kind) || !strings.Contains(err.Error(), job.ID) {
		t.Fatalf("busy error %q does not name job %s/%s", err, job.Kind, job.ID)
	}
	stored, err := store.ChatTurnByID(ctx, chatID, boundary.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "live prompt" {
		t.Fatalf("refused edit wrote the boundary row: %q", stored.Text)
	}

	// An older committed row is before the boundary and stays mutable.
	if err := m.DeleteTurn(ctx, chatID, older.ID); err != nil {
		t.Fatalf("delete older committed row during generation: %v", err)
	}
	if _, err := store.ChatTurnByID(ctx, chatID, older.ID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("older row survived the delete: %v", err)
	}

	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("reply job = %+v, want done", view)
	}
}

// TestTurnFlowSelectRefusedDuringGeneration pins M-21 for selection: while a
// text job covers a committed slot, selecting another of its candidates is
// refused naming the job and writes nothing. A fresh prompt keeps its main slot
// uncommitted, so the fixture holds the party stage open: the main row is
// committed and selectable while the job is still live.
func TestTurnFlowSelectRefusedDuringGeneration(t *testing.T) {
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
	tr := newHoldSecondTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	job, err := m.StartReply(ctx, chatID, "go", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("party stage did not start")
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	mainRow := turnWithText(turns, "first reply")
	if mainRow.ID == 0 {
		t.Fatalf("committed main reply missing while the party stage streams: %+v", turns)
	}
	ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "second reply")
	if len(ids) != 1 {
		t.Fatalf("seeded candidates = %v", ids)
	}

	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", ids[0]); !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("select during the live job = %v, want ErrBusy", err)
	} else if !strings.Contains(err.Error(), job.Kind) || !strings.Contains(err.Error(), job.ID) {
		t.Fatalf("busy error %q does not name job %s/%s", err, job.Kind, job.ID)
	}
	stored, err := store.ChatTurnByID(ctx, chatID, mainRow.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "first reply" {
		t.Fatalf("refused select wrote the row: %q", stored.Text)
	}
	for _, ev := range drainSync(t, sub.Live) {
		if ev.Name == "history_patch" {
			t.Fatalf("refused select published history_patch: %+v", ev.Data)
		}
	}

	// The guard releases with the job: the same select then rewrites the row.
	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("reply job = %+v, want done", view)
	}
	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", ids[0]); err != nil {
		t.Fatalf("select after the job stopped: %v", err)
	}
	if err := m.FlushSelections(ctx, chatID); err != nil {
		t.Fatalf("FlushSelections: %v", err)
	}
	stored, err = store.ChatTurnByID(ctx, chatID, mainRow.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID after select: %v", err)
	}
	if stored.Text != "second reply" {
		t.Fatalf("selected text = %q, want the seeded candidate", stored.Text)
	}
}

// TestTurnFlowDeleteRefusedDuringGeneration pins M-21 for deletes: with a live
// text job, deleting the live boundary row (which owns the whole turn) is
// refused naming the job and the row survives. The allowed case, deleting a row
// before the live boundary, is covered by TestTurnFlowEditRefusedDuringGeneration
// and TestDeleteOldTurnKeepsLiveTurn.
func TestTurnFlowDeleteRefusedDuringGeneration(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"older reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "first", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "live prompt", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	// The live boundary is the user row written after dispatch; wait for it so
	// the covered range is unambiguous.
	var boundary storage.ChatTurn
	deadline := time.Now().Add(5 * time.Second)
	for boundary.ID == 0 {
		if time.Now().After(deadline) {
			t.Fatal("live boundary row was never written")
		}
		turns, err := store.ListChatTurns(ctx, chatID)
		if err != nil {
			t.Fatalf("ListChatTurns: %v", err)
		}
		boundary = turnWithText(turns, "live prompt")
		if boundary.ID == 0 {
			time.Sleep(5 * time.Millisecond)
		}
	}

	err = m.DeleteTurn(ctx, chatID, boundary.ID)
	if !errors.Is(err, apperr.ErrBusy) {
		t.Fatalf("delete of the live boundary = %v, want ErrBusy", err)
	}
	if !strings.Contains(err.Error(), job.Kind) || !strings.Contains(err.Error(), job.ID) {
		t.Fatalf("busy error %q does not name job %s/%s", err, job.Kind, job.ID)
	}
	if _, err := store.ChatTurnByID(ctx, chatID, boundary.ID); err != nil {
		t.Fatalf("refused delete removed the boundary row: %v", err)
	}

	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("reply job = %+v, want done", view)
	}
}

// TestTurnFlowEditClearsSummary pins that a real text edit clears the derived
// rendering state: the stale summary and the compressed rendering both go, so
// scroll cannot prefer them over the edited text.
func TestTurnFlowEditClearsSummary(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"Hello ", "<preplan>LOC: lab</preplan>", "world."}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	reply := turnWithText(turns, "Hello world.")
	if reply.ID == 0 {
		t.Fatalf("committed reply missing: %+v", turns)
	}
	if err := store.SetChatTurnSummary(ctx, chatID, reply.ID, "LOC: lab"); err != nil {
		t.Fatalf("SetChatTurnSummary: %v", err)
	}
	if err := store.SetCompressedText(ctx, chatID, reply.ID, "Hello world. (compressed)"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}
	before, err := store.ChatTurnByID(ctx, chatID, reply.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if before.Summary == nil || !before.Compressed || before.CompressedText == nil {
		t.Fatalf("fixture state not set up: %+v", before)
	}

	if err := m.EditTurn(ctx, chatID, reply.ID, "Hello edited world."); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	after, err := store.ChatTurnByID(ctx, chatID, reply.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID after edit: %v", err)
	}
	if after.Text != "Hello edited world." {
		t.Fatalf("edited text = %q", after.Text)
	}
	if after.Summary != nil {
		t.Fatalf("edit kept the stale summary: %q", *after.Summary)
	}
	if after.Compressed || after.CompressedText != nil {
		t.Fatalf("edit kept the compressed rendering: %+v", after)
	}
}

// TestTurnFlowGreetingRewriteNotify pins the greeting-index rewrite: the row is
// rewritten in place, scroll is told with the row id, and no prompt is marked
// stale (a greeting is not a prompt user turn).
func TestTurnFlowGreetingRewriteNotify(t *testing.T) {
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
	greeting := turnWithText(turns, "greet")
	if greeting.ID == 0 || greeting.Origin != "greeting" {
		t.Fatalf("seeded greeting missing: %+v", turns)
	}
	fs.notifies = nil

	one := 1
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &one})
	if err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}

	edits := 0
	for _, n := range fs.notifies {
		if n.Kind != scroll.ChangeEdited {
			continue
		}
		edits++
		if n.OldestTouched != greeting.ID {
			t.Fatalf("ChangeEdited oldest touched = %d, want the greeting row %d", n.OldestTouched, greeting.ID)
		}
	}
	if edits != 1 {
		t.Fatalf("ChangeEdited events = %d, want exactly one: %+v", edits, fs.notifies)
	}
	rewritten, err := store.ChatTurnByID(ctx, info.ID, greeting.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if rewritten.Text != updated.Greetings[1] {
		t.Fatalf("greeting text = %q, want %q", rewritten.Text, updated.Greetings[1])
	}
	if rewritten.Meta.Prompt != nil && rewritten.Meta.Prompt.Stale {
		t.Fatalf("greeting prompt metadata marked stale: %+v", rewritten.Meta.Prompt)
	}
	if rewritten.Meta.Edited {
		t.Fatalf("greeting rewrite marked edited: %+v", rewritten.Meta)
	}
}
