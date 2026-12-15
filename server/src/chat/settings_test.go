package chat_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/user"
)

// TestUpdateSettings pins scenario switching, toggle storage, and the
// SessionInfo view.
func TestUpdateSettings(t *testing.T) {
	t.Parallel()
	m, fs, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	fs.notifies = nil

	scenario := "pokemon"
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Scenario:         &scenario,
		Instructions:     map[string]bool{"core_rules": false, "always_rules": false},
		PostInstructions: map[string]bool{"format_reminder": false},
		Promptbook:       map[string]bool{"style_guide": false},
		PromptbookRefs:   []string{"style_guide"},
	})
	if err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	if updated.ScenarioName != "pokemon" {
		t.Fatalf("scenario = %q", updated.ScenarioName)
	}
	if updated.Instructions["core_rules"] != false {
		t.Fatalf("instructions = %v", updated.Instructions)
	}
	if _, ok := updated.Instructions["always_rules"]; ok {
		t.Fatalf("required set stored an override: %v", updated.Instructions)
	}
	if updated.PostInstructions["format_reminder"] != false {
		t.Fatalf("post_instructions = %v", updated.PostInstructions)
	}
	if updated.Promptbook["style_guide"] != false {
		t.Fatalf("promptbook = %v", updated.Promptbook)
	}
	if len(updated.PromptbookRefs) != 1 || updated.PromptbookRefs[0] != "style_guide" {
		t.Fatalf("promptbook refs = %v", updated.PromptbookRefs)
	}
	// Settings changes request a full scroll rebuild; an empty-log scenario
	// switch also appends the opener boundary.
	if len(fs.notifies) != 2 ||
		fs.notifies[0].Kind != scroll.ChangeAppended ||
		fs.notifies[1].Kind != scroll.ChangeSettings {
		t.Fatalf("notify = %+v, want appended then settings", fs.notifies)
	}

	// Invalid scenario rejected.
	bad := "nope"
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &bad}); err == nil {
		t.Fatal("unknown scenario should fail")
	}

	// Clearing the scenario works.
	empty := ""
	again, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &empty, PromptbookRefs: []string{}})
	if err != nil {
		t.Fatalf("clear scenario: %v", err)
	}
	if again.ScenarioName != "" {
		t.Fatalf("scenario not cleared: %q", again.ScenarioName)
	}
	if len(again.PromptbookRefs) != 0 {
		t.Fatalf("promptbook refs not cleared: %v", again.PromptbookRefs)
	}
}

// TestInvalidSettingsPatchKeepsQueuedJobs pins the same rule for generation
// work: a rejected PATCH must not cancel the running text job. A second text
// job is refused by the S2 admission rule instead of queuing.
func TestInvalidSettingsPatchKeepsQueuedJobs(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "Tester", Config: map[string]any{
		"generation": map[string]any{"global_queue_max": 4, "per_chat_queue_max": 4},
	}}); err != nil {
		t.Fatalf("user: %v", err)
	}
	m.SetCharacterDeps(nil, users)

	tr := &blockingTransport{started: make(chan struct{}), release: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})
	if _, err := m.StartReply(ctx, chatID, "one", ""); err != nil {
		t.Fatalf("first: %v", err)
	}
	<-tr.started
	if _, err := m.StartReply(ctx, chatID, "two", ""); !errors.Is(err, chat.ErrBusy) {
		t.Fatalf("second text job = %v, want ErrBusy", err)
	}
	if active := m.ListJobs(chatID, true); len(active) != 1 {
		t.Fatalf("active jobs before patch = %d, want 1", len(active))
	}

	bad := "missing"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &bad}); err == nil {
		t.Fatal("invalid scenario accepted")
	}
	if active := m.ListJobs(chatID, true); len(active) != 1 {
		t.Fatalf("invalid patch changed jobs: %d, want 1", len(active))
	}

	close(tr.release)
	m.CancelChat(context.Background(), chatID)
}

// TestUpdateSettingsContextAndCompressor pins the per-chat window budget
// and compression overrides: values round-trip, clears inherit, invalid
// budgets are rejected.
func TestUpdateSettingsContextAndCompressor(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}

	maxTokens, rebuildTurns := 12000, 8
	rate, keep, minChars := 0.5, 6, 120
	chunkSize, chunkOverlap := 512, 25
	model := "Xenova/test"
	quantize := "fp16"
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Context: &chat.ContextSettingsPatch{MaxTokens: &maxTokens, RebuildTurns: &rebuildTurns},
		Compressor: &chat.CompressorSettingsPatch{
			Rate: &rate, KeepTurns: &keep, MinChars: &minChars,
			ChunkSize: &chunkSize, ChunkOverlap: &chunkOverlap,
			Model: &model, Quantize: &quantize,
		},
	})
	if err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	if updated.Context == nil || updated.Context.MaxTokens != 12000 || updated.Context.RebuildTurns != 8 {
		t.Fatalf("context = %+v", updated.Context)
	}
	if updated.Compressor["rate"] != 0.5 || updated.Compressor["keep_turns"] != float64(6) {
		t.Fatalf("compressor = %+v", updated.Compressor)
	}
	if updated.Compressor["quantize"] != "fp16" {
		t.Fatalf("compressor quantize = %+v", updated.Compressor)
	}
	if updated.Compressor["chunk_size"] != float64(512) || updated.Compressor["chunk_overlap"] != float64(25) {
		t.Fatalf("compressor chunks = %+v", updated.Compressor)
	}

	// Clears return individual fields to inherited values.
	updated, err = m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Context:    &chat.ContextSettingsPatch{Clear: []string{"max_tokens"}},
		Compressor: &chat.CompressorSettingsPatch{Clear: []string{"keep_turns"}},
	})
	if err != nil {
		t.Fatalf("clear UpdateSettings: %v", err)
	}
	if updated.Context == nil || updated.Context.MaxTokens != 0 || updated.Context.RebuildTurns != 8 {
		t.Fatalf("context after clear = %+v", updated.Context)
	}
	if _, ok := updated.Compressor["keep_turns"]; ok {
		t.Fatalf("keep_turns not cleared: %+v", updated.Compressor)
	}
	if updated.Compressor["rate"] != 0.5 {
		t.Fatalf("compressor rate lost: %+v", updated.Compressor)
	}

	bad := 999
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Context: &chat.ContextSettingsPatch{RebuildTurns: &bad},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid rebuild turns = %v", err)
	}
	badRate := 2.0
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Compressor: &chat.CompressorSettingsPatch{Rate: &badRate},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid rate = %v", err)
	}
	badQuantize := "q3"
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Compressor: &chat.CompressorSettingsPatch{Quantize: &badQuantize},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid quantize = %v", err)
	}
	badChunk := 300
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Compressor: &chat.CompressorSettingsPatch{ChunkSize: &badChunk},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid chunk size = %v", err)
	}
	badOverlap := 31
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{
		Compressor: &chat.CompressorSettingsPatch{ChunkOverlap: &badOverlap},
	}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("invalid chunk overlap = %v", err)
	}
}

// TestUpdateSettingsInvalidConnection pins connection validation.
func TestUpdateSettingsInvalidConnection(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	bad := int64(999)
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{ConnectionID: &bad}); err == nil {
		t.Fatal("unknown connection should fail")
	}
}

// TestUpdateSettingsGreeting pins scenario/greeting selection: switching
// scenario resets to its first greeting, an explicit index is validated,
// and clearing the scenario removes the greeting.
func TestUpdateSettingsGreeting(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	scenario := "pokemon"
	patched, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &scenario})
	if err != nil {
		t.Fatalf("set scenario: %v", err)
	}
	if patched.GreetingIndex == nil || *patched.GreetingIndex != 0 {
		t.Fatalf("greeting after scenario switch = %v, want 0", patched.GreetingIndex)
	}

	two := 2
	patched, err = m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &two})
	if err != nil {
		t.Fatalf("set greeting: %v", err)
	}
	if patched.GreetingIndex == nil || *patched.GreetingIndex != 2 {
		t.Fatalf("greeting = %v, want 2", patched.GreetingIndex)
	}

	bad := 4
	if _, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &bad}); err == nil {
		t.Fatal("out-of-range greeting should fail")
	}

	empty := ""
	patched, err = m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{Scenario: &empty})
	if err != nil {
		t.Fatalf("clear scenario: %v", err)
	}
	if patched.GreetingIndex != nil {
		t.Fatalf("greeting after clearing scenario = %v, want nil", patched.GreetingIndex)
	}
}

// TestUpdateSettingsClearsSwipes pins that a settled swipe keeps its row and
// text across a context change, while the new scenario's opener appends at the
// tail. S3 has no production path that mints a second candidate, so the buffer
// is seeded directly.
func TestUpdateSettingsClearsSwipes(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"reply one"}}, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	targetID := turns[len(turns)-1].ID
	if ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "reply two"); len(ids) != 1 {
		t.Fatalf("seeded candidates = %v", ids)
	} else if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", ids[0]); err != nil {
		t.Fatalf("SelectCurrentCandidate: %v", err)
	}
	// The annotation is immediate; the row write is a coalesced debounce, so
	// flush it like any seal trigger before changing the context.
	if err := m.FlushSelections(ctx, chatID); err != nil {
		t.Fatalf("FlushSelections: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after swipe: %v", err)
	}
	if turns[len(turns)-1].ID != targetID || turns[len(turns)-1].Text != "reply two" {
		t.Fatalf("swipe did not update in place: %+v", turns)
	}
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	// The selected variant was committed, not dropped, and the new scenario's
	// opener was appended at the tail.
	turns, err = store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) != 3 || turns[1].Text != "reply two" || turns[1].ID != targetID {
		t.Fatalf("turns after settings change = %+v", turns)
	}
	if turns[2].Origin != "greeting" || turns[2].Text == "" {
		t.Fatalf("scenario switch did not append a greeting: %+v", turns)
	}
}

// TestUpdateSettingsFlushesPendingSelection pins the seal rule: a successful
// patch drops the current turn, so the still-debounced selection write lands
// first and the selected text survives exactly once.
func TestUpdateSettingsFlushesPendingSelection(t *testing.T) {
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
	if ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "Second reply."); len(ids) != 1 {
		t.Fatalf("seeded candidates = %v", ids)
	}
	next, restore := chat.CaptureSelectionTimersForTest(m)
	defer restore()
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || len(main.Candidates) != 2 {
		t.Fatalf("swipe candidates = %+v", main)
	}
	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", main.Candidates[1].ID); err != nil {
		t.Fatalf("SelectCurrentCandidate: %v", err)
	}
	if next() == nil {
		t.Fatal("selection did not arm the debounced write")
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "Second reply." {
		t.Fatalf("selected text after seal = %q, want the pending candidate", stored.Text)
	}
	if n := historyPatchesFor(drainSync(t, sub.Live), original.ID); n != 1 {
		t.Fatalf("selection row writes = %d, want exactly one", n)
	}
	// The flush stopped the timer; firing the captured callback must not
	// write the row a second time.
	if flush := next(); flush != nil {
		flush()
	}
	if n := historyPatchesFor(drainSync(t, sub.Live), original.ID); n != 0 {
		t.Fatalf("stopped debounce wrote the row again: %d extra patches", n)
	}
}

// TestUpdateSettingsRejectedPatchKeepsPendingSelection pins validation-before-
// flush: a rejected patch leaves the committed row and the pending selection
// untouched, and the selection still lands on the next flush.
func TestUpdateSettingsRejectedPatchKeepsPendingSelection(t *testing.T) {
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
	if ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "Second reply."); len(ids) != 1 {
		t.Fatalf("seeded candidates = %v", ids)
	}
	next, restore := chat.CaptureSelectionTimersForTest(m)
	defer restore()
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || len(main.Candidates) != 2 {
		t.Fatalf("swipe candidates = %+v", main)
	}
	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", main.Candidates[1].ID); err != nil {
		t.Fatalf("SelectCurrentCandidate: %v", err)
	}

	bad := "missing"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &bad}); err == nil {
		t.Fatal("invalid scenario accepted")
	}
	stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "First reply." {
		t.Fatalf("rejected patch wrote the row: %q", stored.Text)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	flush := next()
	if flush == nil {
		t.Fatal("rejected patch cleared the pending selection")
	}
	flush()
	stored, err = store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID after flush: %v", err)
	}
	if stored.Text != "Second reply." {
		t.Fatalf("pending selection lost after rejected patch: %q", stored.Text)
	}
	if n := historyPatchesFor(drainSync(t, sub.Live), original.ID); n != 1 {
		t.Fatalf("selection row writes = %d, want exactly one", n)
	}
}

// historyPatchesFor counts committed-row patches for one turn id.
func historyPatchesFor(events []chat.SyncEvent, turnID int64) int {
	n := 0
	for _, ev := range events {
		if ev.Name != "history_patch" {
			continue
		}
		data, ok := ev.Data.(chat.SyncEventData)
		if ok && data.Turn != nil && data.Turn.ID == turnID {
			n++
		}
	}
	return n
}

// TestGreetingTurnFollowsSelection pins greeting swipes: selecting a
// different scenario greeting rewrites the already-materialized first
// assistant turn.
func TestGreetingTurnFollowsSelection(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	member := int64(0)
	if _, err := m.AppendTurn(ctx, info.ID, "user", &member, "hello"); err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(turns) < 2 || turns[0].Origin != "greeting" {
		t.Fatalf("greeting turn not marked: %+v", turns)
	}
	loaded, err := m.SessionInfo(ctx, info.ID)
	if err != nil {
		t.Fatalf("SessionInfo: %v", err)
	}
	if len(loaded.Greetings) < 2 {
		t.Fatalf("scenario greetings missing: %+v", loaded.Greetings)
	}
	one := 1
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &one})
	if err != nil {
		t.Fatalf("select greeting: %v", err)
	}
	turns, err = store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after select: %v", err)
	}
	if turns[0].Text != updated.Greetings[1] {
		t.Fatalf("greeting text = %q, want %q", turns[0].Text, updated.Greetings[1])
	}
	if turns[0].Meta.Edited {
		t.Fatalf("greeting rewrite marked edited: %+v", turns[0].Meta)
	}
}

// TestScenarioSwitchAppendsGreeting pins C-01: switching scenarios appends the
// new opener at the tail and never rewrites history, even when the first turn
// is a normal reply (the old sync mistook it for the greeting).
func TestScenarioSwitchAppendsGreeting(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hello", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	// A boundary delete now removes its whole turn, so drop the user prompt (and
	// its reply) and rebuild the shape with a plain assistant row: the first
	// turn is a normal reply and no greeting row exists yet.
	for i := 0; i < len(turns)-1; i++ {
		if err := m.DeleteTurn(ctx, chatID, turns[i].ID); err != nil {
			t.Fatalf("DeleteTurn %d: %v", turns[i].ID, err)
		}
	}
	if _, err := m.AppendTurn(ctx, chatID, "assistant", nil, "first reply"); err != nil {
		t.Fatalf("AppendTurn reply: %v", err)
	}
	before, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if len(before) != 1 || before[0].Role != "assistant" {
		t.Fatalf("fixture turns = %+v", before)
	}

	scenario := "pokemon"
	info, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario})
	if err != nil {
		t.Fatalf("switch scenario: %v", err)
	}
	after, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after switch: %v", err)
	}
	if len(after) != 2 {
		t.Fatalf("turns after switch = %+v, want the reply plus one greeting", after)
	}
	if after[0].ID != before[0].ID || after[0].Text != before[0].Text {
		t.Fatalf("history was rewritten: %+v -> %+v", before[0], after[0])
	}
	last := after[1]
	if last.Role != "assistant" || last.Origin != "greeting" ||
		last.Meta.OwnerKind != "greeting" {
		t.Fatalf("appended greeting = %+v", last)
	}
	if info.GreetingIndex == nil || *info.GreetingIndex != 0 {
		t.Fatalf("greeting index after switch = %v", info.GreetingIndex)
	}
	if !strings.HasPrefix(last.Text, "greet one") {
		t.Fatalf("appended greeting text = %q", last.Text)
	}
}

// TestGreetingSwipeRewritesNewestGreeting pins the tail arrows after an append:
// the newest greeting is rewritten and earlier turns are untouched.
func TestGreetingSwipeRewritesNewestGreeting(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hello", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)
	scenario := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &scenario}); err != nil {
		t.Fatalf("switch scenario: %v", err)
	}
	before, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	one := 1
	updated, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{GreetingIndex: &one})
	if err != nil {
		t.Fatalf("select greeting: %v", err)
	}
	if len(updated.Greetings) < 2 {
		t.Fatalf("greetings = %+v", updated.Greetings)
	}
	after, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after swipe: %v", err)
	}
	if len(after) != len(before) {
		t.Fatalf("swipe changed the turn count: %d -> %d", len(before), len(after))
	}
	for i := 0; i < len(before)-1; i++ {
		if after[i].ID != before[i].ID || after[i].Text != before[i].Text {
			t.Fatalf("swipe touched turn %d: %+v -> %+v", i, before[i], after[i])
		}
	}
	last := after[len(after)-1]
	if last.ID != before[len(before)-1].ID || last.Origin != "greeting" {
		t.Fatalf("swipe target = %+v, want the appended greeting", last)
	}
	if last.Text != updated.Greetings[1] {
		t.Fatalf("greeting text = %q, want %q", last.Text, updated.Greetings[1])
	}
}

// TestScenarioSwitchReplacesTailGreeting pins D-136: switching again before
// the user writes replaces the opening greeting instead of stacking a second
// one, and the story turns before it are untouched.
func TestScenarioSwitchReplacesTailGreeting(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hello", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	commitDrafts(t, m, chatID)

	pokemon := "pokemon"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &pokemon}); err != nil {
		t.Fatalf("switch to pokemon: %v", err)
	}
	first, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	greeting := first[len(first)-1]
	if greeting.Origin != "greeting" || !strings.HasPrefix(greeting.Text, "greet one") {
		t.Fatalf("appended greeting = %+v", greeting)
	}

	noir := "noir"
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Scenario: &noir}); err != nil {
		t.Fatalf("switch to noir: %v", err)
	}
	second, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after second switch: %v", err)
	}
	if len(second) != len(first) {
		t.Fatalf("second switch stacked turns: %d -> %d", len(first), len(second))
	}
	for i := 0; i < len(second)-1; i++ {
		if second[i].ID != first[i].ID || second[i].Text != first[i].Text {
			t.Fatalf("history was rewritten: %+v -> %+v", first[i], second[i])
		}
	}
	last := second[len(second)-1]
	if last.ID != greeting.ID {
		t.Fatalf("tail greeting id = %d, want the replaced %d", last.ID, greeting.ID)
	}
	if last.Origin != "greeting" || !strings.HasPrefix(last.Text, "noir one") {
		t.Fatalf("replaced greeting = %+v", last)
	}
}
