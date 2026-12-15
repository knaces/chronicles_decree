package chat_test

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// blockingFirstTransport streams one delta, blocks the first call, then lets
// a fixture start a new prompt before the provider returns.
type blockingFirstTransport struct {
	started chan struct{}
	release chan struct{}
	calls   atomic.Int32
}

func (p *blockingFirstTransport) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	if p.calls.Add(1) == 1 {
		if onDelta != nil {
			if err := onDelta(api.Delta{Text: "first reply"}); err != nil {
				return "", err
			}
		}
		close(p.started)
		<-p.release
		return "first reply", nil
	}
	return "", nil
}

// TestCompletionCommitsImmediately pins commit-on-completion: the assistant
// row exists at its reserved position before any explicit commit.
func TestCompletionCommitsImmediately(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.payload = partyPayload()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"reply"}}, fakeSecrets{})

	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user := turnWithRole(turns, "user")
	reply := turnWithText(turns, "reply")
	if user.ID == 0 || reply.ID == 0 {
		t.Fatalf("completed reply was not committed immediately: %+v", turns)
	}
	if want := user.Position + 1000; reply.Position != want {
		t.Fatalf("reply position = %v, want reserved %v (turns=%+v)", reply.Position, want, turns)
	}
}

// TestLateCompletionStaysBeforeNewPrompt pins turn-token rejection: text
// already streamed when a new prompt lands is committed before that prompt,
// and the late provider result must not append into the new turn.
func TestLateCompletionStaysBeforeNewPrompt(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.payload = partyPayload()

	tr := &blockingFirstTransport{started: make(chan struct{}), release: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})
	done := make(chan error, 1)
	go func() {
		done <- m.Reply(ctx, chatID, "first", noopEmit)
	}()
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(tr.release) }) }
	defer release()

	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("first provider call did not start")
	}

	member := int64(0)
	if _, err := m.AppendTurn(ctx, chatID, "user", &member, "second"); err != nil {
		t.Fatalf("AppendTurn second prompt: %v", err)
	}
	release()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("first Reply: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("first Reply did not finish after release")
	}
	commitDrafts(t, m, chatID)

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	second := turnWithText(turns, "second")
	late := turnWithText(turns, "first reply")
	if second.ID == 0 {
		t.Fatalf("second prompt missing: %+v", turns)
	}
	if late.ID == 0 {
		t.Fatalf("streamed text was lost instead of committed before the new prompt: %+v", turns)
	}
	if late.Position > second.Position || (late.Position == second.Position && late.ID > second.ID) {
		t.Fatalf("late completion appended into the new turn: late=%+v second=%+v", late, second)
	}
	if n := countText(turns, "first reply"); n != 1 {
		t.Fatalf("streamed text appears %d times, want 1 (turns=%+v)", n, turns)
	}
}

// TestSyncSnapshotDerivesLastTurn pins reload derivation: without a live
// buffer the newest prompt and its committed rows form the current turn.
func TestSyncSnapshotDerivesLastTurn(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	// Closing drops the in-memory frontier; the snapshot must rebuild it.
	if err := m.CloseSession(ctx, chatID); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user := turnWithRole(turns, "user")
	reply := turnWithText(turns, "reply")
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != user.ID {
		t.Fatalf("derived anchor = %d, want %d", snap.CurrentTurn.AnchorID, user.ID)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || main.Committed != reply.ID || main.Pending {
		t.Fatalf("derived main slot = %+v, want committed %d", main, reply.ID)
	}
	if len(main.Candidates) == 0 || main.Candidates[0].Text != "reply" {
		t.Fatalf("derived candidate = %+v", main.Candidates)
	}
}

// TestSyncSnapshotBlankPrompt pins the boundary-only shape: the newest prompt
// anchors the turn with its identity slot alone. Derivation never invents a
// pending main slot; pending comes from an active generation only.
func TestSyncSnapshotBlankPrompt(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	member := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &member, "hi")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != prompt.ID {
		t.Fatalf("anchor = %d, want %d", snap.CurrentTurn.AnchorID, prompt.ID)
	}
	user, ok := syncSlotByKey(snap.CurrentTurn.Slots, "user")
	if !ok || user.Committed != prompt.ID || user.Pending {
		t.Fatalf("user slot = %+v", user)
	}
	if len(snap.CurrentTurn.Slots) != 1 {
		t.Fatalf("boundary-only slots = %+v, want the identity slot alone", snap.CurrentTurn.Slots)
	}
	if main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main"); ok {
		t.Fatalf("boundary-only snapshot derived a phantom main slot: %+v", main)
	}
}

// TestSyncEventsMonotonicAndTMPToDB pins the chat-wide seq and the temp-id
// remap: a delta carries a TMP id, the commit maps it to the chatlog id.
func TestSyncEventsMonotonicAndTMPToDB(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &blockingFirstTransport{started: make(chan struct{}), release: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()
	if sub.Snapshot == nil {
		t.Fatal("initial subscription has no snapshot")
	}

	done := make(chan error, 1)
	go func() { done <- m.Reply(ctx, chatID, "hi", noopEmit) }()
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(tr.release) }) }
	defer release()

	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider call did not start")
	}

	var lastSeq int64
	var delta *chat.SyncEvent
	var commit *chat.SyncEvent
	deadline := time.After(5 * time.Second)
	for delta == nil {
		select {
		case ev, open := <-sub.Live:
			if !open {
				t.Fatal("sync subscription closed early")
			}
			if ev.Seq <= lastSeq {
				t.Fatalf("seq not monotonic: %d after %d", ev.Seq, lastSeq)
			}
			lastSeq = ev.Seq
			if ev.Name == "stream_delta" {
				e := ev
				delta = &e
			}
		case <-deadline:
			t.Fatalf("timed out waiting for delta (delta=%v)", delta != nil)
		}
	}
	release()
	commitDeadline := time.After(5 * time.Second)
	for commit == nil {
		select {
		case ev, open := <-sub.Live:
			if !open {
				t.Fatal("sync subscription closed early")
			}
			if ev.Seq <= lastSeq {
				t.Fatalf("seq not monotonic: %d after %d", ev.Seq, lastSeq)
			}
			lastSeq = ev.Seq
			if ev.Name == "turn_committed" {
				e := ev
				commit = &e
			}
		case <-commitDeadline:
			t.Fatalf("timed out waiting for commit (commit=%v)", commit != nil)
		}
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Reply: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Reply did not finish")
	}

	deltaData, ok := delta.Data.(chat.SyncEventData)
	if !ok || !strings.HasPrefix(deltaData.TurnID, "TMP_") {
		t.Fatalf("delta turn id = %+v", delta.Data)
	}
	commitData, ok := commit.Data.(chat.SyncEventData)
	if !ok || commitData.TmpID != deltaData.TurnID {
		t.Fatalf("commit tmp id = %+v, want %q", commit.Data, deltaData.TurnID)
	}
	id, err := strconv.ParseInt(commitData.TurnID, 10, 64)
	if err != nil || id == 0 {
		t.Fatalf("commit turn id = %q", commitData.TurnID)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if reply := turnWithText(turns, "first reply"); reply.ID != id {
		t.Fatalf("committed row = %d, event = %d", reply.ID, id)
	}
}

// TestSyncSnapshotOnReconnect pins the reconnect rule: a cursor at the
// current seq attaches live; an old cursor or epoch returns a snapshot.
func TestSyncSnapshotOnReconnect(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}

	live, err := m.SubscribeSync(ctx, chatID, snap.Seq, snap.Epoch)
	if err != nil {
		t.Fatalf("SubscribeSync current: %v", err)
	}
	live.Close()
	if live.Snapshot != nil {
		t.Fatalf("current cursor rebuilt a snapshot: %+v", live.Snapshot)
	}

	stale, err := m.SubscribeSync(ctx, chatID, 0, snap.Epoch)
	if err != nil {
		t.Fatalf("SubscribeSync old cursor: %v", err)
	}
	stale.Close()
	if stale.Snapshot == nil {
		t.Fatal("old cursor did not fall back to a snapshot")
	}

	epochStale, err := m.SubscribeSync(ctx, chatID, snap.Seq, snap.Epoch+999)
	if err != nil {
		t.Fatalf("SubscribeSync stale epoch: %v", err)
	}
	epochStale.Close()
	if epochStale.Snapshot == nil {
		t.Fatal("epoch mismatch did not force a snapshot")
	}

	check := m.SyncCheck(chatID, snap.Epoch, snap.Seq)
	if !check.Healthy {
		t.Fatalf("matching health check = %+v", check)
	}
	if m.SyncCheck(chatID, snap.Epoch+1, snap.Seq).Healthy {
		t.Fatal("stale epoch reported healthy")
	}
}

// TestGreetingEditUpdatesOneRow pins that selecting another scenario greeting
// rewrites the single committed greeting row in place.
func TestGreetingEditUpdatesOneRow(t *testing.T) {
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
	one := 1
	updated, err := m.UpdateSettings(ctx, info.ID, chat.SettingsPatch{GreetingIndex: &one})
	if err != nil {
		t.Fatalf("UpdateSettings: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	greetings := 0
	var greeting storage.ChatTurn
	for _, turn := range turns {
		if turn.Origin == "greeting" {
			greetings++
			greeting = turn
		}
	}
	if greetings != 1 {
		t.Fatalf("greeting rows = %d, want 1 (turns=%+v)", greetings, turns)
	}
	if greeting.Text != updated.Greetings[1] {
		t.Fatalf("greeting text = %q, want %q", greeting.Text, updated.Greetings[1])
	}
}

// TestSyncSnapshotGreetingOnly pins the greeting frontier before the first
// prompt: the committed greeting row is the current panel turn, and its slot
// is a committed identity slot with no candidates.
func TestSyncSnapshotGreetingOnly(t *testing.T) {
	t.Parallel()
	m, _, _ := newStack(t)
	ctx := context.Background()
	info, err := m.CreateSession(ctx, chat.CreateSessionOpts{
		UniverseName: "CYOA", ScenarioName: "pokemon", GreetingIndex: 0,
	})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	snap, err := m.SyncSnapshot(ctx, info.ID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	slot, ok := syncSlotByKey(snap.CurrentTurn.Slots, "greeting")
	if !ok || !slot.Locked || slot.Committed == 0 || len(slot.Candidates) != 0 {
		t.Fatalf("greeting slot = %+v (slots=%+v)", slot, snap.CurrentTurn.Slots)
	}
	if snap.CurrentTurn.AnchorID != slot.Committed {
		t.Fatalf("greeting anchor = %d, want greeting row %d", snap.CurrentTurn.AnchorID, slot.Committed)
	}
}

// TestSelectCurrentCandidateUpdatesSameRow pins in-place selection: choosing an
// older swipe candidate rewrites text without changing id or position. S3 has
// no production path that mints a second candidate on a fresh row, so the
// buffer is seeded directly.
func TestSelectCurrentCandidateUpdatesSameRow(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &scriptedTransport{replies: []string{"First reply."}}
	m.SetReplyDeps(tr, fakeSecrets{})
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
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || len(main.Candidates) != 2 {
		t.Fatalf("swipe candidates = %+v", main)
	}
	row, err := m.SelectCurrentCandidate(ctx, chatID, "main", main.Candidates[0].ID)
	if err != nil {
		t.Fatalf("SelectCurrentCandidate: %v", err)
	}
	if row.ID != original.ID || row.Position != original.Position || row.Text != "First reply." {
		t.Fatalf("selection changed identity: before=%+v after=%+v", original, row)
	}
	// The row write is coalesced; flush it before reading the store.
	if err := m.FlushSelections(ctx, chatID); err != nil {
		t.Fatalf("FlushSelections: %v", err)
	}
	stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "First reply." || stored.Position != original.Position {
		t.Fatalf("flushed row = %+v, want the selected text at the same position", stored)
	}
}

// TestContinueRejectsUserTail pins the O-3 default: a prompt with no reply is
// the generate case, so continue refuses it with the machine code the client
// routes on and writes no row.
func TestContinueRejectsUserTail(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"reply"}}, fakeSecrets{})
	member := int64(0)
	prompt, err := m.AppendTurn(ctx, chatID, "user", &member, "hi")
	if err != nil {
		t.Fatalf("AppendTurn: %v", err)
	}
	if err := m.Continue(ctx, chatID, prompt.ID, noopEmit); !errors.Is(err, apperr.ErrGenerateRequired) {
		t.Fatalf("Continue = %v, want ErrGenerateRequired", err)
	}
	if _, err := m.StartContinue(ctx, chatID, prompt.ID, ""); !errors.Is(err, apperr.ErrGenerateRequired) {
		t.Fatalf("StartContinue = %v, want ErrGenerateRequired", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	if n := countText(turns, "hi"); n != 1 {
		t.Fatalf("prompt duplicated: %+v", turns)
	}
	if n := countText(turns, "reply"); n != 0 {
		t.Fatalf("rejected continue wrote a reply: %+v", turns)
	}
}

// TestHistoryEventsOnEditAndDelete pins the client patch/delete contract.
func TestHistoryEventsOnEditAndDelete(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "hi", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()
	turns, err := m.ListTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListTurns: %v", err)
	}
	reply := turnWithText(turns, "reply")
	if err := m.EditTurn(ctx, chatID, reply.ID, "edited"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	patch := waitSyncEvent(t, sub.Live, "history_patch")
	data, ok := patch.Data.(chat.SyncEventData)
	if !ok || data.Turn == nil || data.Turn.ID != reply.ID || data.Turn.Text != "edited" {
		t.Fatalf("history patch = %+v", patch.Data)
	}
	if err := m.DeleteTurn(ctx, chatID, reply.ID); err != nil {
		t.Fatalf("DeleteTurn: %v", err)
	}
	del := waitSyncEvent(t, sub.Live, "history_delete")
	deleted, ok := del.Data.(chat.SyncEventData)
	if !ok || len(deleted.IDs) != 1 || deleted.IDs[0] != reply.ID {
		t.Fatalf("history delete = %+v", del.Data)
	}
}

func waitSyncEvent(t *testing.T, live <-chan chat.SyncEvent, name string) chat.SyncEvent {
	t.Helper()
	// Same rationale as waitJob: t.Parallel() across the whole package makes a
	// 5 s wall-clock cap flaky under load; a missing event still fails.
	deadline := time.After(30 * time.Second)
	for {
		select {
		case ev, open := <-live:
			if !open {
				t.Fatalf("sync stream closed while waiting for %s", name)
			}
			if ev.Name == name {
				return ev
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %s", name)
		}
	}
}

func syncSlotByKey(slots []chat.SyncSlot, key string) (chat.SyncSlot, bool) {
	for _, slot := range slots {
		if slot.Key == key {
			return slot, true
		}
	}
	return chat.SyncSlot{}, false
}

func turnWithText(turns []storage.ChatTurn, text string) storage.ChatTurn {
	for _, turn := range turns {
		if strings.Contains(turn.Text, text) {
			return turn
		}
	}
	return storage.ChatTurn{}
}

func turnWithRole(turns []storage.ChatTurn, role string) storage.ChatTurn {
	for _, turn := range turns {
		if turn.Role == role {
			return turn
		}
	}
	return storage.ChatTurn{}
}

func countText(turns []storage.ChatTurn, text string) int {
	n := 0
	for _, turn := range turns {
		if strings.Contains(turn.Text, text) {
			n++
		}
	}
	return n
}
