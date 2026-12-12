package chat_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
)

// TestF8BoundedDelete pins TR-16: deleting a boundary removes exactly its turn
// [edge, nextBoundary edge), never orphans its responses and never touches a
// later turn. history_delete is published before any close, and deleting an
// older sealed boundary does not close the live overlay.
func TestF8BoundedDelete(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply", "second reply", "third reply"}}, fakeSecrets{})
	for _, prompt := range []string{"first prompt", "second prompt", "third prompt"} {
		if err := m.Reply(ctx, chatID, prompt, noopEmit); err != nil {
			t.Fatalf("Reply %q: %v", prompt, err)
		}
	}
	turns := regenerateTurns(t, m, chatID)
	middle := turnWithText(turns, "second prompt")
	middleReply := turnWithText(turns, "second reply")
	next := turnWithText(turns, "third prompt")
	nextReply := turnWithText(turns, "third reply")
	if middle.ID == 0 || middleReply.ID == 0 || next.ID == 0 || nextReply.ID == 0 {
		t.Fatalf("fixture turns = %v", turnTexts(turns))
	}
	firstReply := turnWithText(turns, "first reply")
	middleReplyID := middleReply.ID
	imageID, err := store.CreateImage(ctx, chatID, storage.ImageRecord{
		Position: middleReply.Position, AnchorTurnID: &middleReplyID, Status: "ready", Origin: "manual",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	if err := m.DeleteTurn(ctx, chatID, middle.ID); err != nil {
		t.Fatalf("DeleteTurn boundary: %v", err)
	}
	turns = regenerateTurns(t, m, chatID)
	for _, gone := range []storage.ChatTurn{middle, middleReply} {
		if _, ok := turnByID(turns, gone.ID); ok {
			t.Fatalf("row %d (%q) survived the bounded delete", gone.ID, gone.Text)
		}
	}
	for _, kept := range []storage.ChatTurn{next, nextReply} {
		row, ok := turnByID(turns, kept.ID)
		if !ok || row.Position != kept.Position || row.Text != kept.Text {
			t.Fatalf("later turn row %+v changed: %+v", kept, row)
		}
	}
	if len(turns) != 4 {
		t.Fatalf("turns = %v, want the first turn plus the untouched third turn", turnTexts(turns))
	}
	image, err := store.GetImage(ctx, chatID, imageID)
	if err != nil {
		t.Fatalf("GetImage: %v", err)
	}
	if image.AnchorTurnID == nil || *image.AnchorTurnID != firstReply.ID {
		t.Fatalf("image anchor = %v, want the nearest surviving row %d", image.AnchorTurnID, firstReply.ID)
	}
	// Ordinals re-derive from boundaries: the newest boundary still anchors.
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != next.ID {
		t.Fatalf("anchor = %d, want the later boundary %d", snap.CurrentTurn.AnchorID, next.ID)
	}

	events := drainSync(t, sub.Live)
	delAt := -1
	for i, ev := range events {
		switch ev.Name {
		case "history_delete":
			delAt = i
			data, ok := ev.Data.(chat.SyncEventData)
			if !ok || len(data.IDs) != 2 {
				t.Fatalf("history_delete ids = %+v", ev.Data)
			}
			deleted := map[int64]bool{data.IDs[0]: true, data.IDs[1]: true}
			if !deleted[middle.ID] || !deleted[middleReply.ID] {
				t.Fatalf("history_delete ids = %v, want the whole deleted turn", data.IDs)
			}
		case "current_turn_closed":
			t.Fatalf("deleting an older sealed turn closed the live overlay: %+v", ev.Data)
		}
	}
	if delAt < 0 {
		t.Fatal("bounded delete published no history_delete")
	}

	// Deleting the live boundary closes the turn after history_delete.
	sub2, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync live: %v", err)
	}
	defer sub2.Close()
	if err := m.DeleteTurn(ctx, chatID, next.ID); err != nil {
		t.Fatalf("DeleteTurn live boundary: %v", err)
	}
	delAt, closeAt := -1, -1
	for i, ev := range drainSync(t, sub2.Live) {
		switch ev.Name {
		case "history_delete":
			delAt = i
		case "current_turn_closed":
			closeAt = i
		}
	}
	if delAt < 0 || closeAt < 0 || delAt > closeAt {
		t.Fatalf("event order history_delete=%d current_turn_closed=%d", delAt, closeAt)
	}
}

// TestF8RangeDelete pins the range delete's event contract: the ids match the
// deleted rows and history_delete precedes current_turn_closed.
func TestF8RangeDelete(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply", "second reply"}}, fakeSecrets{})
	for _, prompt := range []string{"first prompt", "second prompt"} {
		if err := m.Reply(ctx, chatID, prompt, noopEmit); err != nil {
			t.Fatalf("Reply %q: %v", prompt, err)
		}
	}
	turns := regenerateTurns(t, m, chatID)
	first := turnWithText(turns, "first prompt")
	if first.ID == 0 {
		t.Fatalf("fixture turns = %v", turnTexts(turns))
	}
	want := map[int64]bool{}
	for _, text := range []string{"first prompt", "first reply", "second prompt", "second reply"} {
		row := turnWithText(turns, text)
		if row.ID == 0 {
			t.Fatalf("fixture row %q missing: %v", text, turnTexts(turns))
		}
		want[row.ID] = true
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	deleted, images, err := m.DeleteTurnsFrom(ctx, chatID, first.ID, false)
	if err != nil {
		t.Fatalf("DeleteTurnsFrom: %v", err)
	}
	if deleted != len(want) || images != 0 {
		t.Fatalf("deleted=%d images=%d, want %d/0", deleted, images, len(want))
	}
	if turns = regenerateTurns(t, m, chatID); len(turns) != 0 {
		t.Fatalf("turns = %v, want nothing before the deleted range", turnTexts(turns))
	}
	if _, err := store.ChatTurnByID(ctx, chatID, first.ID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("first row survived: %v", err)
	}

	delAt, closeAt := -1, -1
	for i, ev := range drainSync(t, sub.Live) {
		switch ev.Name {
		case "history_delete":
			delAt = i
			data, ok := ev.Data.(chat.SyncEventData)
			if !ok || len(data.IDs) != len(want) {
				t.Fatalf("history_delete = %+v", ev.Data)
			}
			for _, id := range data.IDs {
				if !want[id] {
					t.Fatalf("history_delete id %d is not a deleted row", id)
				}
			}
		case "current_turn_closed":
			closeAt = i
		}
	}
	if delAt < 0 || closeAt < 0 || delAt > closeAt {
		t.Fatalf("event order history_delete=%d current_turn_closed=%d", delAt, closeAt)
	}
}

// TestF24DeleteResponse pins R6 on committed rows: one response disappears with
// its boundary intact, a boundary deletes its whole turn, and deleting the last
// response leaves the turn empty with R5 available.
func TestF24DeleteResponse(t *testing.T) {
	t.Parallel()
	m, _, _, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply", "second reply", "regenerated"}}, fakeSecrets{})
	for _, prompt := range []string{"first prompt", "second prompt"} {
		if err := m.Reply(ctx, chatID, prompt, noopEmit); err != nil {
			t.Fatalf("Reply %q: %v", prompt, err)
		}
	}
	turns := regenerateTurns(t, m, chatID)
	firstPrompt := turnWithText(turns, "first prompt")
	firstReply := turnWithText(turns, "first reply")
	secondPrompt := turnWithText(turns, "second prompt")
	secondReply := turnWithText(turns, "second reply")
	if firstPrompt.ID == 0 || firstReply.ID == 0 || secondPrompt.ID == 0 || secondReply.ID == 0 {
		t.Fatalf("fixture turns = %v", turnTexts(turns))
	}

	// One response: the row goes, both boundaries and the other turn stay.
	if err := m.DeleteTurn(ctx, chatID, firstReply.ID); err != nil {
		t.Fatalf("DeleteTurn response: %v", err)
	}
	turns = regenerateTurns(t, m, chatID)
	if _, ok := turnByID(turns, firstReply.ID); ok {
		t.Fatalf("response %d survived", firstReply.ID)
	}
	for _, kept := range []storage.ChatTurn{firstPrompt, secondPrompt, secondReply} {
		if _, ok := turnByID(turns, kept.ID); !ok {
			t.Fatalf("row %d (%q) was removed with the response", kept.ID, kept.Text)
		}
	}

	// A boundary removes exactly its turn, not later rows.
	if err := m.DeleteTurn(ctx, chatID, secondPrompt.ID); err != nil {
		t.Fatalf("DeleteTurn boundary: %v", err)
	}
	turns = regenerateTurns(t, m, chatID)
	if _, ok := turnByID(turns, secondReply.ID); ok {
		t.Fatalf("response %d survived its boundary delete", secondReply.ID)
	}
	if len(turns) != 1 || turns[0].ID != firstPrompt.ID {
		t.Fatalf("turns = %v, want only the first boundary", turnTexts(turns))
	}

	// The boundary is last with an empty tail: R5 is available.
	view := runRegenerate(t, m, chatID, firstPrompt.ID)
	if view.State != chat.JobDone {
		t.Fatalf("R5 job = %+v", view)
	}
	turns = regenerateTurns(t, m, chatID)
	if len(turns) != 2 || turns[1].Text != "regenerated" {
		t.Fatalf("turns after R5 = %v", turnTexts(turns))
	}
	if turns[1].Position != firstPrompt.Position+1000 {
		t.Fatalf("generated position = %v, want %v", turns[1].Position, firstPrompt.Position+1000)
	}
}

// TestF24DeleteCandidate pins C-2: an unselected removal reindexes and publishes
// one reset; a selected removal with candidates left rewrites the committed row
// through the debounce; the last candidate deletes the row and leaves the turn
// empty; a live text job is refused and an unknown candidate is not found.
func TestF24DeleteCandidate(t *testing.T) {
	t.Parallel()

	t.Run("unselected removal resets once", func(t *testing.T) {
		t.Parallel()
		m, _, store, chatID := newReplyStack(t)
		ctx := context.Background()
		m.SetReplyDeps(&scriptedTransport{replies: []string{"original"}}, fakeSecrets{})
		if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
			t.Fatalf("Reply: %v", err)
		}
		turns := regenerateTurns(t, m, chatID)
		original := turnWithText(turns, "original")
		ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "second", "third")
		if len(ids) != 2 {
			t.Fatalf("seeded candidates = %v", ids)
		}
		before, err := m.SyncSnapshot(ctx, chatID)
		if err != nil {
			t.Fatalf("SyncSnapshot: %v", err)
		}

		sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
		if err != nil {
			t.Fatalf("SubscribeSync: %v", err)
		}
		defer sub.Close()

		index, total, err := m.DeleteCandidate(ctx, chatID, "main", ids[0])
		if err != nil {
			t.Fatalf("DeleteCandidate: %v", err)
		}
		if index != 1 || total != 2 {
			t.Fatalf("index/total = %d/%d, want 1/2", index, total)
		}
		events := drainSync(t, sub.Live)
		if len(events) != 1 || events[0].Name != "current_turn_reset" {
			t.Fatalf("events = %+v, want exactly one reset", events)
		}
		if events[0].Seq <= before.Seq {
			t.Fatalf("reset seq = %d, want a new seq above %d", events[0].Seq, before.Seq)
		}
		snap, err := m.SyncSnapshot(ctx, chatID)
		if err != nil {
			t.Fatalf("SyncSnapshot after: %v", err)
		}
		main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
		if !ok || len(main.Candidates) != 2 || main.Index != 1 {
			t.Fatalf("main slot = %+v", main)
		}
		stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
		if err != nil || stored.Text != "original" {
			t.Fatalf("unselected delete wrote the row: %+v err=%v", stored, err)
		}
	})

	t.Run("selected removal rewrites the committed row", func(t *testing.T) {
		t.Parallel()
		m, _, store, chatID := newReplyStack(t)
		ctx := context.Background()
		m.SetReplyDeps(&scriptedTransport{replies: []string{"original"}}, fakeSecrets{})
		if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
			t.Fatalf("Reply: %v", err)
		}
		turns := regenerateTurns(t, m, chatID)
		original := turnWithText(turns, "original")
		ids := chat.SeedSwipeCandidatesForTest(m, chatID, "main", "second", "third")
		if len(ids) != 2 {
			t.Fatalf("seeded candidates = %v", ids)
		}
		next, restore := chat.CaptureSelectionTimersForTest(m)
		defer restore()

		sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
		if err != nil {
			t.Fatalf("SubscribeSync: %v", err)
		}
		defer sub.Close()

		// The selected candidate is the last one (index 2); removing it clamps
		// to the new length (index 1 -> "second").
		index, total, err := m.DeleteCandidate(ctx, chatID, "main", ids[1])
		if err != nil {
			t.Fatalf("DeleteCandidate: %v", err)
		}
		if index != 1 || total != 2 {
			t.Fatalf("index/total = %d/%d, want 1/2", index, total)
		}
		for _, ev := range drainSync(t, sub.Live) {
			if ev.Name == "history_patch" {
				t.Fatal("candidate delete wrote the row synchronously")
			}
		}
		flush := next()
		if flush == nil {
			t.Fatal("no debounced write was scheduled for the clamped selection")
		}
		flush()
		stored, err := store.ChatTurnByID(ctx, chatID, original.ID)
		if err != nil {
			t.Fatalf("ChatTurnByID: %v", err)
		}
		if stored.Text != "second" {
			t.Fatalf("committed text = %q, want the clamped selection", stored.Text)
		}
	})

	t.Run("last candidate deletes the row", func(t *testing.T) {
		t.Parallel()
		m, _, store, chatID := newReplyStack(t)
		ctx := context.Background()
		m.SetReplyDeps(&scriptedTransport{replies: []string{"original", "regenerated"}}, fakeSecrets{})
		if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
			t.Fatalf("Reply: %v", err)
		}
		turns := regenerateTurns(t, m, chatID)
		original := turnWithText(turns, "original")
		boundary := turnWithRole(turns, "user")

		sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
		if err != nil {
			t.Fatalf("SubscribeSync: %v", err)
		}
		defer sub.Close()

		index, total, err := m.DeleteCandidate(ctx, chatID, "main", "main:0")
		if err != nil {
			t.Fatalf("DeleteCandidate: %v", err)
		}
		if index != 0 || total != 0 {
			t.Fatalf("index/total = %d/%d, want 0/0", index, total)
		}
		if _, err := store.ChatTurnByID(ctx, chatID, original.ID); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("committed row survived the last-candidate delete: %v", err)
		}
		var removed, deleted bool
		for _, ev := range drainSync(t, sub.Live) {
			switch ev.Name {
			case "slot_remove":
				if data, ok := ev.Data.(chat.SyncEventData); ok && data.Slot == "main" {
					removed = true
				}
			case "history_delete":
				deleted = true
			}
		}
		if !removed || !deleted {
			t.Fatalf("slot_remove=%v history_delete=%v", removed, deleted)
		}
		snap, err := m.SyncSnapshot(ctx, chatID)
		if err != nil {
			t.Fatalf("SyncSnapshot: %v", err)
		}
		if _, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main"); ok {
			t.Fatal("main slot survived the last-candidate delete")
		}
		if snap.CurrentTurn.AnchorID != boundary.ID {
			t.Fatalf("anchor = %d, want the boundary %d", snap.CurrentTurn.AnchorID, boundary.ID)
		}
		// The turn is empty, so R5 can generate a replacement.
		if view := runRegenerate(t, m, chatID, boundary.ID); view.State != chat.JobDone {
			t.Fatalf("R5 job = %+v", view)
		}
		turns = regenerateTurns(t, m, chatID)
		if len(turns) != 2 || turns[1].Text != "regenerated" {
			t.Fatalf("turns after R5 = %v", turnTexts(turns))
		}
	})

	t.Run("live text job refused", func(t *testing.T) {
		t.Parallel()
		m, _, _, chatID := newReplyStack(t)
		ctx := context.Background()
		tr := newBlockingTransport()
		m.SetReplyDeps(tr, fakeSecrets{})
		job, err := m.StartReply(ctx, chatID, "go", "")
		if err != nil {
			t.Fatalf("StartReply: %v", err)
		}
		<-tr.started
		_, _, err = m.DeleteCandidate(ctx, chatID, "main", "main:0")
		if !errors.Is(err, apperr.ErrBusy) {
			t.Fatalf("DeleteCandidate during a live job = %v, want ErrBusy", err)
		}
		if !strings.Contains(err.Error(), job.ID) {
			t.Fatalf("busy error %q does not name job %s", err, job.ID)
		}
		close(tr.release)
		if view := waitJob(t, m, chatID, job.ID); view.State != chat.JobDone {
			t.Fatalf("reply job = %+v", view)
		}
	})

	t.Run("unknown candidate not found", func(t *testing.T) {
		t.Parallel()
		m, _, _, chatID := newReplyStack(t)
		ctx := context.Background()
		m.SetReplyDeps(&scriptedTransport{replies: []string{"original"}}, fakeSecrets{})
		if err := m.Reply(ctx, chatID, "go", noopEmit); err != nil {
			t.Fatalf("Reply: %v", err)
		}
		if _, _, err := m.DeleteCandidate(ctx, chatID, "main", "nope"); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("unknown candidate = %v, want ErrNotFound", err)
		}
		if _, _, err := m.DeleteCandidate(ctx, chatID, "missing", "main:0"); !errors.Is(err, storage.ErrNotFound) {
			t.Fatalf("unknown slot = %v, want ErrNotFound", err)
		}
	})
}

// TestDeleteOldTurnKeepsLiveTurn pins that deleting an older sealed turn never
// publishes current_turn_closed for the live turn.
func TestDeleteOldTurnKeepsLiveTurn(t *testing.T) {
	t.Parallel()
	m, _, store, chatID := newReplyStack(t)
	ctx := context.Background()
	m.SetReplyDeps(&scriptedTransport{replies: []string{"first reply", "second reply"}}, fakeSecrets{})
	for _, prompt := range []string{"first prompt", "second prompt"} {
		if err := m.Reply(ctx, chatID, prompt, noopEmit); err != nil {
			t.Fatalf("Reply %q: %v", prompt, err)
		}
	}
	turns := regenerateTurns(t, m, chatID)
	first := turnWithText(turns, "first prompt")
	second := turnWithText(turns, "second prompt")
	secondReply := turnWithText(turns, "second reply")
	if first.ID == 0 || second.ID == 0 || secondReply.ID == 0 {
		t.Fatalf("fixture turns = %v", turnTexts(turns))
	}

	sub, err := m.SubscribeSync(ctx, chatID, 0, 0)
	if err != nil {
		t.Fatalf("SubscribeSync: %v", err)
	}
	defer sub.Close()

	if err := m.DeleteTurn(ctx, chatID, first.ID); err != nil {
		t.Fatalf("DeleteTurn older boundary: %v", err)
	}
	var deleted bool
	for _, ev := range drainSync(t, sub.Live) {
		switch ev.Name {
		case "history_delete":
			deleted = true
		case "current_turn_closed":
			t.Fatalf("older delete closed the live turn: %+v", ev.Data)
		}
	}
	if !deleted {
		t.Fatal("older delete published no history_delete")
	}
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		t.Fatalf("SyncSnapshot: %v", err)
	}
	if snap.CurrentTurn.AnchorID != second.ID {
		t.Fatalf("anchor = %d, want the live boundary %d", snap.CurrentTurn.AnchorID, second.ID)
	}
	main, ok := syncSlotByKey(snap.CurrentTurn.Slots, "main")
	if !ok || main.Committed != secondReply.ID {
		t.Fatalf("live main slot = %+v, want committed %d", main, secondReply.ID)
	}
	if _, err := store.ChatTurnByID(ctx, chatID, first.ID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("older boundary survived: %v", err)
	}
}
