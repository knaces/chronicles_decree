package chat_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// TestF4PartyGrouped pins the grouped party commit contract: one assistant row
// per matched member at main+seq*1000, origin/phase party with the member id,
// live <turn> sections split into rows, and no row for the grouped wrapper.
func TestF4PartyGrouped(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	ids := addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	grouped := `<turn character="Mira">Mira speaks.</turn><turn character="Jax">Jax speaks.</turn>`
	m.SetReplyDeps(&queueTransport{replies: []string{"Main reply.", grouped}}, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var mainRow storage.ChatTurn
	byMember := map[int64]storage.ChatTurn{}
	users := 0
	for _, turn := range turns {
		switch {
		case turn.Role == "user":
			users++
		case turn.Meta.Slot == "main":
			mainRow = turn
		}
		if turn.Member != nil && *turn.Member > 0 {
			byMember[*turn.Member] = turn
		}
		if turn.Meta.Slot == "party:group" {
			t.Fatalf("grouped wrapper committed a row: %+v", turn)
		}
		if strings.Contains(turn.Text, "<turn") {
			t.Fatalf("grouped markup persisted in a row: %q", turn.Text)
		}
	}
	if mainRow.ID == 0 || len(turns) != 4 || users != 1 || len(byMember) != 2 {
		t.Fatalf("turns = %+v, want one boundary + main + one row per member", turns)
	}
	wantText := map[int64]string{ids[0]: "Mira speaks.", ids[1]: "Jax speaks."}
	for seq, id := range ids {
		row, ok := byMember[id]
		if !ok {
			t.Fatalf("member %d has no row: %+v", id, turns)
		}
		wantPos := mainRow.Position + float64(seq+1)*1000
		if row.Position != wantPos {
			t.Fatalf("member %d position = %v, want %v", id, row.Position, wantPos)
		}
		if row.Role != "assistant" || row.Origin != "party" ||
			row.Meta.Phase != "party" || row.Meta.OwnerKind != "party" || row.Meta.OwnerMember != id {
			t.Fatalf("member %d row = %+v meta=%+v", id, row, row.Meta)
		}
		if row.Text != wantText[id] {
			t.Fatalf("member %d text = %q, want %q", id, row.Text, wantText[id])
		}
	}
}

// TestF4PartyError pins C-1: a grouped reply with no <turn> section commits its
// raw text as one generic party row (member nil) and ends the job with a
// forward error naming the parse failure; every started slot terminates.
func TestF4PartyError(t *testing.T) {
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
	if view.State != chat.JobError || view.Code != apperr.CodeUpstream {
		t.Fatalf("job = %+v, want an upstream parse error", view)
	}
	if !strings.Contains(view.Error, "did not parse") {
		t.Fatalf("job error %q does not name the parse failure", view.Error)
	}

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	var group *storage.ChatTurn
	memberRows := 0
	for i := range turns {
		if turns[i].Member != nil && *turns[i].Member > 0 {
			memberRows++
		}
		if turns[i].Meta.Slot == "party:group" {
			group = &turns[i]
		}
	}
	if memberRows != 0 {
		t.Fatalf("fabricated %d member rows for a malformed grouped reply", memberRows)
	}
	if group == nil || group.Origin != "party" || group.Member != nil || group.Text != raw {
		t.Fatalf("group row = %+v, want the raw text as one generic party row", group)
	}
	main := turnWithText(turns, "Main reply.")
	if main.ID == 0 || group.Position <= main.Position {
		t.Fatalf("group row position = %v, want it after the committed main %v", group.Position, main.Position)
	}

	events := drainSync(t, sub.Live)
	assertSlotErrorOrder(t, events)
	bySlot := slotEvents(events)
	if bySlot["party:group"]["slot_start"] != 1 ||
		bySlot["party:group"]["slot_complete"] != 1 ||
		bySlot["party:group"]["slot_remove"] != 0 {
		t.Fatalf("party:group terminals = %+v, want one committed start", bySlot["party:group"])
	}
	for slot, counts := range bySlot {
		if counts["slot_start"] == 0 {
			continue
		}
		if counts["slot_complete"]+counts["slot_remove"] != 1 {
			t.Fatalf("slot %q has a dangling slot_start: %+v", slot, counts)
		}
	}
}

// TestF6EditUser pins the user-boundary edit contract: the row changes in place
// (id/position/scope kept), FTS follows the new text, the derived summary and
// compression are cleared, downstream prompts go stale, and a live generation
// refuses the edit with ErrBusy.
func TestF6EditUser(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"assistant reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "quillfeather prompt", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	user := turnWithRole(turns, "user")
	reply := turnWithText(turns, "assistant reply")
	if user.ID == 0 || reply.ID == 0 {
		t.Fatalf("fixture rows missing: %+v", turns)
	}
	if err := store.SetChatTurnSummary(ctx, chatID, user.ID, "USER SUMMARY"); err != nil {
		t.Fatalf("SetChatTurnSummary: %v", err)
	}
	if err := store.SetCompressedText(ctx, chatID, user.ID, "compressed user"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}
	before, err := store.ChatTurnByID(ctx, chatID, user.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if before.Summary == nil || !before.Compressed || before.CompressedText == nil {
		t.Fatalf("fixture state not set up: %+v", before)
	}
	snapBefore, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot before: %v", err)
	}
	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	if err := m.EditTurn(ctx, chatID, user.ID, "zebracorn prompt"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	patch := waitSyncEvent(t, sub.Live, "history_patch")
	patchData, ok := patch.Data.(chat.SyncEventData)
	if !ok || patchData.Turn == nil || patchData.Turn.ID != user.ID || !patchData.Turn.Meta.Edited {
		t.Fatalf("history_patch = %+v, want edited meta on user row %d", patch.Data, user.ID)
	}
	after, err := store.ChatTurnByID(ctx, chatID, user.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID after: %v", err)
	}
	if after.Text != "zebracorn prompt" {
		t.Fatalf("edited text = %q", after.Text)
	}
	if !after.Meta.Edited {
		t.Fatalf("edited user meta = %+v, want Edited=true", after.Meta)
	}
	if after.ID != before.ID || after.Position != before.Position {
		t.Fatalf("edit moved the row: before=%+v after=%+v", before, after)
	}
	if after.Summary != nil {
		t.Fatalf("edit kept the stale summary: %q", *after.Summary)
	}
	if after.Compressed || after.CompressedText != nil {
		t.Fatalf("edit kept the compressed rendering: %+v", after)
	}

	hits, err := m.Search(ctx, chat.SearchRequest{Text: "zebracorn", Scope: "chat", ChatID: chatID})
	if err != nil {
		t.Fatalf("Search new text: %v", err)
	}
	if len(hits.Hits) != 1 || hits.Hits[0].TurnID != user.ID || hits.Hits[0].Role != "user" {
		t.Fatalf("FTS hits = %+v, want the edited user row %d", hits.Hits, user.ID)
	}
	old, err := m.Search(ctx, chat.SearchRequest{Text: "quillfeather", Scope: "chat", ChatID: chatID})
	if err != nil {
		t.Fatalf("Search old text: %v", err)
	}
	if len(old.Hits) != 0 {
		t.Fatalf("FTS still matches the replaced text: %+v", old.Hits)
	}

	downstream, err := store.ChatTurnByID(ctx, chatID, reply.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID reply: %v", err)
	}
	if downstream.Meta.Prompt == nil || !downstream.Meta.Prompt.Stale {
		t.Fatalf("downstream prompt = %+v, want stale", downstream.Meta.Prompt)
	}

	snapAfter, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot after: %v", err)
	}
	if snapAfter.CurrentTurn.AnchorID != snapBefore.CurrentTurn.AnchorID ||
		snapAfter.CurrentTurn.Position != snapBefore.CurrentTurn.Position {
		t.Fatalf("edit changed the scope: before=%+v after=%+v",
			snapBefore.CurrentTurn, snapAfter.CurrentTurn)
	}
	if snapEdited(snapAfter, user.ID) == false {
		t.Fatalf("snapshot history missing edited meta on row %d: %+v", user.ID, snapAfter.History)
	}

	// A live text generation covers the boundary row: the edit is refused with
	// the conflicting job and the row is left untouched.
	tr := newBlockingTransport()
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "live prompt", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	<-tr.started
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
		t.Fatalf("ChatTurnByID boundary: %v", err)
	}
	if stored.Text != "live prompt" {
		t.Fatalf("refused edit wrote the boundary row: %q", stored.Text)
	}
	close(tr.release)
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
		t.Fatalf("reply job = %+v, want done", view)
	}
}

// TestF7EditAssistant pins the assistant-row edit contract: same clearing of
// the derived rendering state, the committed candidate annotation follows the
// edit, and no row is reordered or added.
func TestF7EditAssistant(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&fakeTransport{chunks: []string{"assistant reply"}}, fakeSecrets{})
	if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	reply := turnWithText(turns, "assistant reply")
	if reply.ID == 0 {
		t.Fatalf("fixture reply missing: %+v", turns)
	}
	if err := store.SetChatTurnSummary(ctx, chatID, reply.ID, "REPLY SUMMARY"); err != nil {
		t.Fatalf("SetChatTurnSummary: %v", err)
	}
	if err := store.SetCompressedText(ctx, chatID, reply.ID, "compressed reply"); err != nil {
		t.Fatalf("SetCompressedText: %v", err)
	}
	snapBefore, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot before: %v", err)
	}
	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	if err := m.EditTurn(ctx, chatID, reply.ID, "edited reply"); err != nil {
		t.Fatalf("EditTurn: %v", err)
	}
	patch := waitSyncEvent(t, sub.Live, "history_patch")
	patchData, ok := patch.Data.(chat.SyncEventData)
	if !ok || patchData.Turn == nil || patchData.Turn.ID != reply.ID || !patchData.Turn.Meta.Edited {
		t.Fatalf("history_patch = %+v, want edited meta on reply row %d", patch.Data, reply.ID)
	}
	if patchData.Turn.Meta.Prompt == nil || !patchData.Turn.Meta.Prompt.Stale {
		t.Fatalf("history_patch prompt = %+v, want stale preserved", patchData.Turn.Meta.Prompt)
	}
	after, err := store.ChatTurnByID(ctx, chatID, reply.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if after.Text != "edited reply" {
		t.Fatalf("edited text = %q", after.Text)
	}
	if !after.Meta.Edited {
		t.Fatalf("edited reply meta = %+v, want Edited=true", after.Meta)
	}
	if after.Meta.Prompt == nil || !after.Meta.Prompt.Stale {
		t.Fatalf("edited reply prompt = %+v, want stale preserved", after.Meta.Prompt)
	}
	if after.ID != reply.ID || after.Position != reply.Position {
		t.Fatalf("edit moved the row: before=%+v after=%+v", reply, after)
	}
	if after.Summary != nil || after.Compressed || after.CompressedText != nil {
		t.Fatalf("edit kept derived rendering state: %+v", after)
	}

	turnsAfter, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after: %v", err)
	}
	if len(turnsAfter) != len(turns) {
		t.Fatalf("edit added rows: before=%d after=%d", len(turns), len(turnsAfter))
	}
	for i := range turns {
		if turnsAfter[i].ID != turns[i].ID || turnsAfter[i].Position != turns[i].Position {
			t.Fatalf("edit reordered rows at %d: %+v vs %+v", i, turns[i], turnsAfter[i])
		}
	}

	snapAfter, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot after: %v", err)
	}
	if snapAfter.CurrentTurn.AnchorID != snapBefore.CurrentTurn.AnchorID ||
		snapAfter.CurrentTurn.Position != snapBefore.CurrentTurn.Position {
		t.Fatalf("assistant edit changed the scope: %+v", snapAfter.CurrentTurn)
	}
	mainSlot, ok := syncSlotByKey(snapAfter.CurrentTurn.Slots, "main")
	if !ok || mainSlot.Committed != reply.ID || len(mainSlot.Candidates) != 1 {
		t.Fatalf("main slot = %+v, want the edited committed row", mainSlot)
	}
	if mainSlot.Candidates[0].Text != "edited reply" {
		t.Fatalf("candidate annotation = %q, want the edited text", mainSlot.Candidates[0].Text)
	}
	if snapEdited(snapAfter, reply.ID) == false {
		t.Fatalf("snapshot history missing edited meta on row %d: %+v", reply.ID, snapAfter.History)
	}
}

// snapEdited reports whether the snapshot history row carries the edited marker.
func snapEdited(snap chat.ChatSyncSnapshot, turnID int64) bool {
	for _, turn := range snap.History {
		if turn.ID == turnID {
			return turn.Meta.Edited
		}
	}
	return false
}

// TestF11Resync pins reconnect recovery: after an interrupted generation a
// fresh snapshot (forced by a seq gap) is rebuilt from the DB, drops the live
// placeholder/candidates instead of merging them, and anchors on a boundary row
// that appears in history.
func TestF11Resync(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &stopTransport{chunks: []string{"First ", "part"}, started: make(chan struct{})}
	m.SetReplyDeps(tr, fakeSecrets{})
	job, err := m.StartReply(ctx, chatID, "go", "")
	if err != nil {
		t.Fatalf("StartReply: %v", err)
	}
	select {
	case <-tr.started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider stream did not start")
	}

	// While the generation is live the snapshot legitimately carries the
	// placeholder and its streamed candidate.
	live, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot live: %v", err)
	}
	liveMain, ok := syncSlotByKey(live.CurrentTurn.Slots, "main")
	if !ok || !liveMain.Pending || liveMain.Committed != 0 || len(liveMain.Candidates) == 0 {
		t.Fatalf("live main slot = %+v, want the pending placeholder", liveMain)
	}

	if !m.CancelJob(chatID, job.ID) {
		t.Fatal("CancelJob refused")
	}
	if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobCancelled {
		t.Fatalf("job = %+v, want cancelled", view)
	}

	// A cursor past the ring cannot replay, so the subscription rebuilds a
	// snapshot from the DB instead of merging the interrupted client buffer.
	check := m.SyncCheck(chatID, 0, 0)
	sub, err := m.SubscribeSync(ctx, chatID, check.Seq+10, check.Epoch)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()
	if sub.Snapshot == nil {
		t.Fatal("resync returned no snapshot")
	}
	if len(sub.Replay) != 0 {
		t.Fatalf("resync replayed events instead of a snapshot: %+v", sub.Replay)
	}
	snap := *sub.Snapshot

	turns, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns: %v", err)
	}
	boundary := turnWithRole(turns, "user")
	reply := turnWithText(turns, "First part")
	if boundary.ID == 0 || reply.ID == 0 || len(turns) != 2 {
		t.Fatalf("turns = %+v, want the boundary and the stopped prefix", turns)
	}
	if snap.CurrentTurn.AnchorID != boundary.ID || snap.CurrentTurn.Position != boundary.Position {
		t.Fatalf("anchor = %d@%v, want the boundary %d@%v",
			snap.CurrentTurn.AnchorID, snap.CurrentTurn.Position, boundary.ID, boundary.Position)
	}
	anchorInHistory := false
	for _, turn := range snap.History {
		if turn.ID == boundary.ID {
			anchorInHistory = true
		}
	}
	if !anchorInHistory {
		t.Fatalf("anchor %d missing from the snapshot history", boundary.ID)
	}
	if len(snap.History) != len(turns) {
		t.Fatalf("snapshot history has %d rows, DB has %d", len(snap.History), len(turns))
	}
	for i := range turns {
		if snap.History[i].ID != turns[i].ID {
			t.Fatalf("snapshot row %d = %d, DB row = %d", i, snap.History[i].ID, turns[i].ID)
		}
	}

	mainSlot, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || mainSlot.Pending || mainSlot.Committed != reply.ID {
		t.Fatalf("resynced main slot = %+v, want the committed row with no placeholder", mainSlot)
	}
	if len(mainSlot.Candidates) != 1 || mainSlot.Candidates[0].Text != reply.Text {
		t.Fatalf("resynced candidates = %+v, want only the committed DB text", mainSlot.Candidates)
	}
	for _, slot := range snap.CurrentTurn.Slots {
		if slot.Pending {
			t.Fatalf("resynced snapshot kept a pending placeholder: %+v", slot)
		}
		if strings.HasPrefix(slot.Key, "party:") || strings.HasPrefix(slot.Key, "universe:") {
			t.Fatalf("resynced snapshot kept a dropped stage: %+v", slot)
		}
	}
}

// TestF13Swipe pins selection semantics: the annotation is immediate, the row
// write lands once after the debounce flush, and the selection changes nothing
// else (no new row, no reorder, stable scope, no stale badge).
func TestF13Swipe(t *testing.T) {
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
	if original.ID == 0 || len(turns) != 2 {
		t.Fatalf("fixture turns = %+v", turns)
	}
	if ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "Second reply.", "Third reply."); len(ids) != 2 {
		t.Fatalf("seeded candidates = %v", ids)
	}
	next, restore := chat.CaptureSelectionTimersForTest(m)
	defer restore()

	snapBefore, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot before: %v", err)
	}
	main, ok := syncSlotByKey(snapBefore.CurrentTurn.Slots, "main")
	if !ok || len(main.Candidates) != 3 {
		t.Fatalf("swipe candidates = %+v", main)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	picked := main.Candidates[1]
	if _, err := m.SelectCurrentCandidate(ctx, chatID, "main", picked.ID); err != nil {
		t.Fatalf("select: %v", err)
	}
	events := drainSync(t, sub.Live)
	selects, patches := 0, 0
	selectedID := ""
	for _, ev := range events {
		switch ev.Name {
		case "slot_select":
			selects++
			if data, ok := ev.Data.(chat.SyncEventData); ok {
				selectedID = data.CandidateID
			}
		case "history_patch":
			patches++
		case "current_turn_reset", "current_turn_closed":
			t.Fatalf("selection changed the scope: %s", ev.Name)
		}
	}
	if selects != 1 || selectedID != picked.ID {
		t.Fatalf("slot_select = %d (candidate %q), want one for %q", selects, selectedID, picked.ID)
	}
	if patches != 0 {
		t.Fatalf("history_patch before the debounce fired: %d", patches)
	}
	unchanged, err := store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if unchanged.Text != "First reply." {
		t.Fatalf("selection wrote the row before the flush: %q", unchanged.Text)
	}

	flush := next()
	if flush == nil {
		t.Fatal("no debounced write was scheduled")
	}
	flush()

	events = drainSync(t, sub.Live)
	patches, resets := 0, 0
	for _, ev := range events {
		switch ev.Name {
		case "history_patch":
			patches++
		case "current_turn_reset", "current_turn_closed":
			resets++
		}
	}
	if patches != 1 || resets != 0 {
		t.Fatalf("after flush: patches=%d resets=%d, want one write and no scope change", patches, resets)
	}
	stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
	if err != nil {
		t.Fatalf("ChatTurnByID: %v", err)
	}
	if stored.Text != "Second reply." || stored.Position != original.Position {
		t.Fatalf("flushed row = %+v, want the selected text at %v", stored, original.Position)
	}
	if stored.Meta.Prompt != nil && stored.Meta.Prompt.Stale {
		t.Fatalf("selection marked the row stale: %+v", stored.Meta.Prompt)
	}

	after, err := store.ListChatTurns(ctx, chatID)
	if err != nil {
		t.Fatalf("ListChatTurns after: %v", err)
	}
	if len(after) != len(turns) {
		t.Fatalf("selection added rows: before=%d after=%d", len(turns), len(after))
	}
	for i := range turns {
		if after[i].ID != turns[i].ID || after[i].Position != turns[i].Position {
			t.Fatalf("selection reordered rows at %d: %+v vs %+v", i, turns[i], after[i])
		}
		if after[i].Origin == "party" || after[i].Origin == "universe" {
			t.Fatalf("selection cascaded into a new stage row: %+v", after[i])
		}
	}

	snapAfter, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot after: %v", err)
	}
	if snapAfter.CurrentTurn.AnchorID != snapBefore.CurrentTurn.AnchorID ||
		snapAfter.CurrentTurn.Position != snapBefore.CurrentTurn.Position {
		t.Fatalf("selection changed the scope: %+v", snapAfter.CurrentTurn)
	}
	mainAfter, ok := syncSlotByKey(snapAfter.CurrentTurn.Slots, "main")
	if !ok || mainAfter.Committed != original.ID || mainAfter.Pending || mainAfter.Index != 1 {
		t.Fatalf("main slot after selection = %+v", mainAfter)
	}
}

// TestF17NoAutopilot pins the autopilot guard: a tail with no user boundary
// derives from the existing greeting boundary and writes no synthetic boundary
// row; the snapshot is deterministic across rebuilds.
func TestF17NoAutopilot(t *testing.T) {
	t.Parallel()
	m, _, store := newStack(t)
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
	var greeting storage.ChatTurn
	for _, turn := range turns {
		if turn.Origin == "greeting" {
			greeting = turn
		}
	}
	if greeting.ID == 0 {
		t.Fatalf("fixture greeting missing: %+v", turns)
	}
	tail, err := store.AppendChatTurnMeta(ctx, info.ID, "assistant", nil, "assistant tail", "", "",
		storage.TurnMeta{OwnerKind: "universe", TargetKind: "user", Source: "llm"})
	if err != nil {
		t.Fatalf("append tail: %v", err)
	}
	before, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns before: %v", err)
	}
	if len(before) != 2 {
		t.Fatalf("fixture rows = %+v, want greeting + tail", before)
	}

	first, err := m.SyncSnapshot(ctx, info.ID)
	if err != nil {
		t.Fatalf("SyncSnapshot first: %v", err)
	}
	second, err := m.SyncSnapshot(ctx, info.ID)
	if err != nil {
		t.Fatalf("SyncSnapshot second: %v", err)
	}
	after, err := store.ListChatTurns(ctx, info.ID)
	if err != nil {
		t.Fatalf("ListChatTurns after: %v", err)
	}

	if len(after) != len(before) {
		t.Fatalf("derivation inserted a synthetic row: before=%d after=%d", len(before), len(after))
	}
	for i := range before {
		if after[i].ID != before[i].ID || after[i].Role != before[i].Role {
			t.Fatalf("derivation rewrote row %d: %+v vs %+v", i, before[i], after[i])
		}
		if after[i].Role == "user" {
			t.Fatalf("derivation inserted a synthetic user boundary: %+v", after[i])
		}
	}

	if first.CurrentTurn.AnchorID != greeting.ID || first.CurrentTurn.Position != greeting.Position {
		t.Fatalf("anchor = %d@%v, want the greeting %d@%v",
			first.CurrentTurn.AnchorID, first.CurrentTurn.Position, greeting.ID, greeting.Position)
	}
	anchorInHistory := false
	for _, turn := range first.History {
		if turn.ID == greeting.ID {
			anchorInHistory = true
		}
	}
	if !anchorInHistory {
		t.Fatalf("anchor %d missing from the snapshot history", greeting.ID)
	}
	var tailSlot chat.SyncSlot
	foundTail := false
	for _, slot := range first.CurrentTurn.Slots {
		if slot.Committed == tail.ID {
			tailSlot, foundTail = slot, true
		}
	}
	if !foundTail || tailSlot.Pending {
		t.Fatalf("tail slot = %+v, want the committed assistant tail", tailSlot)
	}

	if second.CurrentTurn.AnchorID != first.CurrentTurn.AnchorID ||
		second.CurrentTurn.Position != first.CurrentTurn.Position ||
		len(second.CurrentTurn.Slots) != len(first.CurrentTurn.Slots) ||
		len(second.History) != len(first.History) {
		t.Fatalf("derived snapshot is not deterministic: %+v vs %+v",
			first.CurrentTurn, second.CurrentTurn)
	}
	for i := range first.CurrentTurn.Slots {
		a, b := first.CurrentTurn.Slots[i], second.CurrentTurn.Slots[i]
		if a.Key != b.Key || a.Committed != b.Committed || a.Pending != b.Pending || a.Reserved != b.Reserved {
			t.Fatalf("slot %d is not deterministic: %+v vs %+v", i, a, b)
		}
	}
	for i := range first.History {
		if first.History[i].ID != second.History[i].ID {
			t.Fatalf("history row %d is not deterministic: %d vs %d",
				i, first.History[i].ID, second.History[i].ID)
		}
	}
}
