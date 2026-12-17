package chat

import (
	"context"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func TestOverlayReserveCommitSettleAndDrop(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Overlay"})
	u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})

	stage, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000)
	if err != nil {
		t.Fatalf("ReserveStage: %v", err)
	}
	if stage.Position != 1000 || stage.RowID != "" || stage.Selected != -1 || stage.Dirty {
		t.Fatalf("reserved stage = %+v", stage)
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "other", 0); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("position collision with row err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["existing_row"] != u.ID {
			t.Fatalf("row collision details = %#v", ae.Details)
		}
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "other", 1000); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("reservation collision err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["stage"] != "main" {
			t.Fatalf("reservation collision details = %#v", ae.Details)
		}
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, " ", 2000); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank stage err = %v", err)
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "neg", -1); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative position err = %v", err)
	}
	// Re-reserving same stage replaces its slot.
	stage, err = env.mgr.ReserveStage(ctx, chat.ID, "main", 1000)
	if err != nil || stage.Candidates != nil || stage.Selected != -1 {
		t.Fatalf("re-reserve = %+v, %v", stage, err)
	}

	stage, err = env.mgr.AddStageCandidate(ctx, chat.ID, "main", "draft one")
	if err != nil || len(stage.Candidates) != 1 || stage.Selected != 0 {
		t.Fatalf("add candidate 1 = %+v, %v", stage, err)
	}
	stage, err = env.mgr.AddStageCandidate(ctx, chat.ID, "main", "draft two")
	if err != nil || len(stage.Candidates) != 2 || stage.Selected != 0 || stage.Dirty {
		t.Fatalf("add candidate 2 = %+v, %v", stage, err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "missing", "x"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("add candidate missing stage err = %v", err)
	}
	stage, err = env.mgr.SelectStageCandidate(ctx, chat.ID, "main", 1)
	if err != nil || stage.Selected != 1 || stage.Dirty {
		t.Fatalf("select unbound = %+v, %v", stage, err)
	}
	if _, err := env.mgr.SelectStageCandidate(ctx, chat.ID, "main", 5); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("select out of range err = %v", err)
	}

	ch, unsub := env.subscribeChanges()
	defer unsub()
	row, committed, err := env.mgr.CommitStage(ctx, chat.ID, "main", StageCommitInput{
		Text: "draft two", Role: "assistant", Author: "A", MemberID: "1", Origin: "party", Meta: RowMeta{Phase: "party"},
	})
	if err != nil || !committed {
		t.Fatalf("CommitStage = %+v committed=%v err=%v", row, committed, err)
	}
	if row.Position != 1000 || row.Role != "assistant" || row.Author != "A" || row.MemberID != "1" ||
		row.Origin != "party" || row.Meta.Phase != "party" || row.Text != "draft two" ||
		row.Parent != u.ID || row.TurnOrdinal != 0 || row.Revision != 1 {
		t.Fatalf("committed row = %+v", row)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeAppended || changes[0].RefID != row.ID {
		t.Fatalf("commit changes = %+v", changes)
	}
	stage, ok := env.mgr.StageState(chat.ID, "main")
	if !ok || stage.RowID != row.ID || stage.RowRevision != 1 || stage.Position != 1000 ||
		len(stage.Candidates) != 2 || stage.Selected != 1 || stage.Dirty {
		t.Fatalf("committed stage = %+v ok=%v", stage, ok)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "draft", 0); len(hits) != 1 || hits[0].Row.ID != row.ID {
		t.Fatalf("committed row FTS hits = %+v", hits)
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "x", 1000); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("reserve committed position err = %v", err)
	}

	// Empty settlement drops placeholder without a row or change.
	drainChanges(ch)
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "empty", 2000); err != nil {
		t.Fatal(err)
	}
	emptyRow, committed, err := env.mgr.SettleStage(ctx, chat.ID, "empty", StageCommitInput{Text: "   ", Role: "assistant"})
	if err != nil || committed || emptyRow.ID != "" {
		t.Fatalf("Settle empty = %+v committed=%v err=%v", emptyRow, committed, err)
	}
	if _, ok := env.mgr.StageState(chat.ID, "empty"); ok {
		t.Fatal("empty settlement left stage record")
	}
	if len(env.rows(chat.ID)) != 2 {
		t.Fatalf("empty settlement created rows: %v", rowIDs(env.rows(chat.ID)))
	}
	if chgs := drainChanges(ch); len(chgs) != 0 {
		t.Fatalf("empty settlement published %+v", chgs)
	}

	// Bound stage selection flush clears compression/lease, updates FTS, and
	// publishes ChangeEdited.
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "bound", 2000); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "bound", "alt"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "bound", "selected"); err != nil {
		t.Fatal(err)
	}
	boundRow, committed, err := env.mgr.CommitStage(ctx, chat.ID, "bound", StageCommitInput{
		Text: "final", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"},
	})
	if err != nil || !committed || boundRow.Position != 2000 || boundRow.Revision != 1 {
		t.Fatalf("bound commit = %+v committed=%v err=%v", boundRow, committed, err)
	}
	stage, _ = env.mgr.StageState(chat.ID, "bound")
	if len(stage.Candidates) != 3 || stage.Candidates[2] != "final" || stage.Selected != 2 {
		t.Fatalf("bound stage candidates = %+v", stage)
	}
	env.seedRowCompression(chat.ID, boundRow.ID, "sum", "comp", "model", env.nowMs()+100000)
	drainChanges(ch)
	stage, err = env.mgr.SelectCandidate(ctx, chat.ID, "bound", 0)
	if err != nil || !stage.Dirty || stage.Selected != 0 {
		t.Fatalf("select bound = %+v, %v", stage, err)
	}
	if err := env.mgr.FlushSelections(ctx, chat.ID); err != nil {
		t.Fatalf("FlushSelections: %v", err)
	}
	stored := env.chatRowInDB(chat.ID, boundRow.ID)
	if stored.Text != "alt" || stored.Revision != 2 || stored.Summary != "" || stored.CompressedText != "" ||
		stored.CompressedAt != 0 || stored.CompressedModel != "" {
		t.Fatalf("flushed row = %+v", stored)
	}
	if env.leaseExists(chat.ID, boundRow.ID) {
		t.Fatal("selection flush did not revoke lease")
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeEdited || changes[0].OldestTouched != boundRow.ID {
		t.Fatalf("selection flush changes = %+v", changes)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "final", 0); len(hits) != 0 {
		t.Fatalf("old bound text still indexed: %+v", hits)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "alt", 0); len(hits) != 1 {
		t.Fatalf("new bound text not indexed: %+v", hits)
	}
	stage, _ = env.mgr.StageState(chat.ID, "bound")
	if stage.Dirty || stage.RowRevision != 2 {
		t.Fatalf("stage after flush = %+v", stage)
	}

	// Settling a bound stage edits the row with revision CAS and keeps
	// candidates (final text appended/selected).
	drainChanges(ch)
	editRow, committed, err := env.mgr.SettleStage(ctx, chat.ID, "bound", StageCommitInput{
		Text: "updated final", Role: "assistant", Origin: "", Meta: RowMeta{Phase: "reply"},
	})
	if err != nil || !committed || editRow.Text != "updated final" || editRow.Revision != 3 || editRow.Position != 2000 {
		t.Fatalf("settle bound = %+v committed=%v err=%v", editRow, committed, err)
	}
	stage, _ = env.mgr.StageState(chat.ID, "bound")
	if len(stage.Candidates) != 4 || stage.Candidates[3] != "updated final" || stage.Selected != 3 || stage.RowRevision != 3 {
		t.Fatalf("stage after bound settle = %+v", stage)
	}
	changes = drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeEdited || changes[0].OldestTouched != editRow.ID {
		t.Fatalf("bound settle changes = %+v", changes)
	}

	// Empty settlement on a row-bound stage leaves the row untouched.
	noRow, committed, err := env.mgr.SettleStage(ctx, chat.ID, "bound", StageCommitInput{Text: "", Role: "assistant"})
	if err != nil || committed || noRow.ID != "" {
		t.Fatalf("empty bound settle = %+v committed=%v err=%v", noRow, committed, err)
	}
	if got := env.chatRowInDB(chat.ID, boundRow.ID); got.Text != "updated final" || got.Revision != 3 {
		t.Fatalf("empty bound settle changed row: %+v", got)
	}

	// DropStage is idempotent.
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "drop", 3000); err != nil {
		t.Fatal(err)
	}
	if err := env.mgr.DropStage(ctx, chat.ID, "drop"); err != nil {
		t.Fatalf("DropStage: %v", err)
	}
	if _, ok := env.mgr.StageState(chat.ID, "drop"); ok {
		t.Fatal("DropStage left stage")
	}
	if err := env.mgr.DropStage(ctx, chat.ID, "drop"); err != nil {
		t.Fatalf("DropStage second: %v", err)
	}
}

func TestSelectionDebounceCoalescingFlushTriggersAndStaleDrop(t *testing.T) {
	env := newChatEnvWithDebounce(t, 60*time.Millisecond)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Debounce"})
	u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "orig", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	_, _ = u, a

	if _, err := env.mgr.BindStageRow(ctx, chat.ID, "main", a.ID); err != nil {
		t.Fatalf("BindStageRow: %v", err)
	}
	for _, text := range []string{"one", "two", "three"} {
		if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", text); err != nil {
			t.Fatal(err)
		}
	}
	// Debounced flush after a single select.
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 1); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return env.chatRowInDB(chat.ID, a.ID).Text == "two" })
	if got := env.chatRowInDB(chat.ID, a.ID); got.Revision != 2 {
		t.Fatalf("debounced row revision = %d, want 2", got.Revision)
	}
	// Rapid selects coalesce into one flush (revision bumps once).
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 0); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 2); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return env.chatRowInDB(chat.ID, a.ID).Text == "three" })
	if got := env.chatRowInDB(chat.ID, a.ID); got.Revision != 3 {
		t.Fatalf("coalesced row revision = %d, want 3 (one flush)", got.Revision)
	}

	// Seal (boundary append) flushes pending selection before appending.
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 0); err != nil {
		t.Fatal(err)
	}
	nextUser := env.appendRow(chat.ID, RowInput{Role: "user", Text: "next"})
	if got := env.chatRowInDB(chat.ID, a.ID); got.Text != "one" || got.Revision != 4 {
		t.Fatalf("seal flush row = %+v", got)
	}
	if nextUser.Parent != "" || nextUser.TurnOrdinal != 1 {
		t.Fatalf("appended boundary = %+v", nextUser)
	}

	// Stale revision flush is dropped without overwriting the row.
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 1); err != nil {
		t.Fatal(err)
	}
	env.directRowEdit(chat.ID, a.ID, "external", true)
	ch, unsub := env.subscribeChanges()
	defer unsub()
	if err := env.mgr.FlushSelections(ctx, chat.ID); err != nil {
		t.Fatalf("FlushSelections stale: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, a.ID); got.Text != "external" {
		t.Fatalf("stale flush overwrote row: %+v", got)
	}
	if chgs := drainChanges(ch); len(chgs) != 0 {
		t.Fatalf("stale flush published %+v", chgs)
	}
	stage, _ := env.mgr.StageState(chat.ID, "main")
	if stage.Dirty {
		t.Fatalf("stale flush left dirty stage: %+v", stage)
	}

	// Missing row stale flush is dropped and clears the row binding.
	b := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "second", Position: posPtr(5000), Meta: RowMeta{Phase: "reply"}})
	if _, err := env.mgr.BindStageRow(ctx, chat.ID, "second", b.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "second", "cand"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "second", 0); err != nil {
		t.Fatal(err)
	}
	sess, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM chat_row WHERE id = ?`, b.ID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM chat_row_fts WHERE row_id = ?`, b.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	sess.Release()
	if err := env.mgr.FlushSelections(ctx, chat.ID); err != nil {
		t.Fatalf("FlushSelections missing row: %v", err)
	}
	stage, ok := env.mgr.StageState(chat.ID, "second")
	if !ok || stage.RowID != "" || stage.Dirty {
		t.Fatalf("missing-row stale stage = %+v ok=%v", stage, ok)
	}
}

func TestSelectionFlushOnBeginLiveActionCloseAndOverlayLoss(t *testing.T) {
	env := newChatEnvWithDebounce(t, 500*time.Millisecond)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Flush"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "orig", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	_, err := env.mgr.BindStageRow(ctx, chat.ID, "main", a.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"first", "second"} {
		if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", text); err != nil {
			t.Fatal(err)
		}
	}
	// New generation start flushes pending selection synchronously.
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 1); err != nil {
		t.Fatal(err)
	}
	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
		t.Fatalf("BeginLiveAction: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, a.ID); got.Text != "second" || got.Revision != 2 {
		t.Fatalf("BeginLiveAction did not flush selection: %+v", got)
	}
	env.mgr.ReleaseLiveAction(chat.ID, "act1")
	env.mgr.ReleaseLiveAction(chat.ID, "act1")

	// Manager.Close flushes pending selections and drops overlay state.
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 0); err != nil {
		t.Fatal(err)
	}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, a.ID); got.Text != "first" || got.Revision != 3 {
		t.Fatalf("Close did not flush selection: %+v", got)
	}
	chgs := drainChanges(ch)
	if len(chgs) != 1 || chgs[0].Kind != scroll.ChangeEdited || chgs[0].OldestTouched != a.ID {
		t.Fatalf("Close flush changes = %+v", chgs)
	}
	if _, ok := env.mgr.StageState(chat.ID, "main"); ok {
		t.Fatal("Close left overlay stage state")
	}
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}

	// A fresh manager over the same store/profile has no in-memory overlay.
	mgr2 := NewManager(env.profile, env.store, env.bus, env.clock.Now, Options{SelectionDebounce: 500 * time.Millisecond, Hooks: env.mgr.hooks})
	defer mgr2.Close()
	if _, ok := mgr2.StageState(chat.ID, "main"); ok {
		t.Fatal("new manager observed old overlay state")
	}
	if _, err := mgr2.ReserveStage(ctx, chat.ID, "main", 2000); err != nil {
		t.Fatalf("fresh manager reserve same stage: %v", err)
	}
	if _, err := mgr2.AddStageCandidate(ctx, chat.ID, "main", "x"); err != nil {
		t.Fatal(err)
	}
	if _, err := mgr2.SelectCandidate(ctx, chat.ID, "main", 0); err != nil {
		t.Fatal(err)
	}
	// Chat delete drops overlay state.
	if err := mgr2.Delete(ctx, chat.ID, 1); err != nil {
		t.Fatalf("mgr2 Delete: %v", err)
	}
	if _, ok := mgr2.StageState(chat.ID, "main"); ok {
		t.Fatal("chat delete left mgr2 overlay stage state")
	}
	_ = mgr2
}

func TestLiveActionGuardsAndOwnerBypass(t *testing.T) {
	env := newChatEnvWithDebounce(t, 500*time.Millisecond)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Guard"})
	u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	p := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "p", Origin: "party", Meta: RowMeta{Phase: "party"}, Position: posPtr(2000)})
	u2 := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u2", Position: posPtr(3000)})
	env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "a2", Position: posPtr(4000), Meta: RowMeta{Phase: "reply"}})
	runner := &recordingRunner{}
	env.mgr.SetStageRunner(runner)

	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
		t.Fatalf("BeginLiveAction: %v", err)
	}
	if live, ok := env.mgr.LiveActionState(chat.ID); !ok || live.ID != "act1" || live.JobID != "job1" || live.Kind != "reply" {
		t.Fatalf("live state = %+v ok=%v", live, ok)
	}
	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act1", JobID: "job1", Kind: "reply"}); err != nil {
		t.Fatalf("idempotent BeginLiveAction same id: %v", err)
	}
	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act2", JobID: "job2", Kind: "reply"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("conflicting BeginLiveAction err = %v", err)
	} else {
		ae, _ := apperr.From(err)
		if ae.Details["action_id"] != "act1" || ae.Details["job_id"] != "job1" || ae.Details["kind"] != "reply" {
			t.Fatalf("live conflict details = %#v", ae.Details)
		}
	}

	// Bind candidate stage before live action so select/remove can be refused.
	// (Bind is not guarded; it only reads the row.)
	// Use a separate chat state: bind now is fine because bind has no guard.
	if _, err := env.mgr.BindStageRow(ctx, chat.ID, "main", a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "cand"); err != nil {
		t.Fatal(err)
	}

	assertConflict := func(name string, err error) {
		t.Helper()
		if !apperr.Is(err, apperr.CodeConflict) {
			t.Errorf("%s err = %v, want conflict", name, err)
			return
		}
		ae, _ := apperr.From(err)
		if ae.Details["action_id"] != "act1" || ae.Details["job_id"] != "job1" {
			t.Errorf("%s conflict details = %#v", name, ae.Details)
		}
	}
	_, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 1, "blocked")
	assertConflict("EditRow", err)
	err = env.mgr.DeleteRow(ctx, chat.ID, a.ID, 1)
	assertConflict("DeleteRow", err)
	err = env.mgr.DeleteRange(ctx, chat.ID, a.ID, p.ID)
	assertConflict("DeleteRange", err)
	_, err = env.mgr.MoveRow(ctx, chat.ID, p.ID, "", u2.ID)
	assertConflict("MoveRow", err)
	_, err = env.mgr.SelectCandidate(ctx, chat.ID, "main", 0)
	assertConflict("SelectCandidate", err)
	_, err = env.mgr.RemoveCandidate(ctx, chat.ID, "main", 0)
	assertConflict("RemoveCandidate", err)
	_, err = env.mgr.Branch(ctx, chat.ID, a.ID, "branch-blocked")
	assertConflict("Branch", err)
	err = env.mgr.Delete(ctx, chat.ID, 1)
	assertConflict("Delete chat", err)
	err = env.mgr.Continue(ctx, chat.ID)
	assertConflict("Continue", err)
	err = env.mgr.RegeneratePrimary(ctx, chat.ID, u.ID)
	assertConflict("RegeneratePrimary", err)
	err = env.mgr.RegenerateParty(ctx, chat.ID, a.ID, []StagePlan{{Stage: "party:group", Origin: "party", Meta: RowMeta{Phase: "party"}}})
	assertConflict("RegenerateParty", err)
	err = env.mgr.DeleteResponse(ctx, chat.ID, a.ID, 1)
	assertConflict("DeleteResponse", err)
	if rows := env.rows(chat.ID); len(rows) != 5 {
		t.Fatalf("guarded mutations changed rows: %v", rowIDs(rows))
	}
	if got := env.chatRowInDB(chat.ID, a.ID); got.Text != "a" || got.Revision != 1 {
		t.Fatalf("guarded edit changed row: %+v", got)
	}
	if list, _ := env.mgr.List(ctx); len(list) != 1 {
		t.Fatalf("guarded delete removed chat: %+v", list)
	}
	if len(runner.requests()) != 0 {
		t.Fatal("guarded operation invoked stage runner")
	}

	// The owning action can mutate through WithActionOwner.
	ownerCtx := WithActionOwner(ctx, "act1")
	if _, err := env.mgr.EditRow(ownerCtx, chat.ID, a.ID, 1, "owner edit"); err != nil {
		t.Fatalf("owner EditRow: %v", err)
	}
	if _, err := env.mgr.SelectCandidate(ownerCtx, chat.ID, "main", 0); err != nil {
		t.Fatalf("owner SelectCandidate: %v", err)
	}

	// Release is idempotent and re-enables normal mutations.
	if _, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 2, "still blocked"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("edit before release err = %v", err)
	}
	env.mgr.ReleaseLiveAction(chat.ID, "other-id")
	if _, ok := env.mgr.LiveActionState(chat.ID); !ok {
		t.Fatal("release with non-matching id removed live action")
	}
	env.mgr.ReleaseLiveAction(chat.ID, "act1")
	env.mgr.ReleaseLiveAction(chat.ID, "act1")
	if _, ok := env.mgr.LiveActionState(chat.ID); ok {
		t.Fatal("live action still registered after release")
	}
	if _, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 2, "after release"); err != nil {
		t.Fatalf("EditRow after release: %v", err)
	}
}

func TestBindStageRowFlushesDirtySelectionBeforeRebind(t *testing.T) {
	env := newChatEnvWithDebounce(t, 5*time.Second)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Rebind"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "orig a", Position: posPtr(1000), Meta: RowMeta{Phase: "reply"}})
	b := env.appendRow(chat.ID, RowInput{Role: "assistant", Text: "orig b", Position: posPtr(2000), Meta: RowMeta{Phase: "reply"}})
	if _, err := env.mgr.BindStageRow(ctx, chat.ID, "main", a.ID); err != nil {
		t.Fatalf("BindStageRow a: %v", err)
	}
	for _, text := range []string{"alt", "selected"} {
		if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", text); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := env.mgr.SelectStageCandidate(ctx, chat.ID, "main", 1); err != nil {
		t.Fatal(err)
	}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	stage, err := env.mgr.BindStageRow(ctx, chat.ID, "main", b.ID)
	if err != nil {
		t.Fatalf("BindStageRow b: %v", err)
	}
	if stage.RowID != b.ID || stage.RowRevision != b.Revision || stage.Position != b.Position || stage.Dirty {
		t.Fatalf("rebound stage = %+v", stage)
	}
	gotA := env.chatRowInDB(chat.ID, a.ID)
	if gotA.Text != "selected" || gotA.Revision != a.Revision+1 {
		t.Fatalf("dirty selection not flushed before rebind: %+v", gotA)
	}
	if gotB := env.chatRowInDB(chat.ID, b.ID); gotB.Text != "orig b" || gotB.Revision != b.Revision {
		t.Fatalf("rebind mutated new target row: %+v", gotB)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeEdited || changes[0].RefID != a.ID {
		t.Fatalf("rebind flush changes = %+v", changes)
	}
}

func TestOverlayAddDropSerializeThroughChatSession(t *testing.T) {
	env := newChatEnvWithDebounce(t, 5*time.Second)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Serialize"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000); err != nil {
		t.Fatal(err)
	}

	held, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire held: %v", err)
	}
	addDone := make(chan error, 1)
	go func() {
		_, aerr := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "c1")
		addDone <- aerr
	}()
	waitEntryRefs(t, env.store, chat.ID, 2)
	select {
	case err := <-addDone:
		held.Release()
		t.Fatalf("AddStageCandidate returned while session held: %v", err)
	default:
	}
	held.Release()
	if err := recvErr(t, addDone); err != nil {
		t.Fatalf("AddStageCandidate after release: %v", err)
	}
	stage, ok := env.mgr.StageState(chat.ID, "main")
	if !ok || len(stage.Candidates) != 1 || stage.Candidates[0] != "c1" {
		t.Fatalf("stage after add = %+v ok=%v", stage, ok)
	}

	held2, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire held2: %v", err)
	}
	dropDone := make(chan error, 1)
	go func() { dropDone <- env.mgr.DropStage(ctx, chat.ID, "main") }()
	waitEntryRefs(t, env.store, chat.ID, 2)
	select {
	case err := <-dropDone:
		held2.Release()
		t.Fatalf("DropStage returned while session held: %v", err)
	default:
	}
	held2.Release()
	if err := recvErr(t, dropDone); err != nil {
		t.Fatalf("DropStage after release: %v", err)
	}
	if _, ok := env.mgr.StageState(chat.ID, "main"); ok {
		t.Fatal("DropStage left stage")
	}

	// Missing chat returns typed NotFound for add; drop is idempotent nil.
	if _, err := env.mgr.AddStageCandidate(ctx, "missing-chat", "main", "x"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("AddStageCandidate missing chat err = %v, want not_found", err)
	}
	if err := env.mgr.DropStage(ctx, "missing-chat", "main"); err != nil {
		t.Fatalf("DropStage missing chat err = %v, want nil", err)
	}
	// Registered chat with missing data files does not create files.
	ghost := env.createChat(CreateInput{Name: "Ghost"})
	ghostPath, _ := env.store.Path(ghost.ID)
	if err := env.store.Delete(ctx, ghost.ID); err != nil {
		t.Fatalf("store.Delete ghost: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, ghost.ID, "main", "x"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("AddStageCandidate missing file err = %v, want not_found", err)
	}
	if err := env.mgr.DropStages(ctx, ghost.ID, "main", "other"); err != nil {
		t.Fatalf("DropStages missing file err = %v, want nil", err)
	}
	if fileExists(ghostPath) {
		t.Fatal("overlay add/drop recreated a missing chat database file")
	}

	// Closed manager returns Busy and a closed store surfaces the closed error.
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "x"); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("AddStageCandidate closed manager err = %v, want busy", err)
	}
	if err := env.mgr.DropStage(ctx, chat.ID, "main"); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("DropStage closed manager err = %v, want busy", err)
	}
}

func TestStagesSnapshotSortedAndMultiDrop(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Stages"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	for _, tc := range []struct {
		name string
		pos  int64
	}{{"zeta", 500}, {"alpha", 1000}, {"mid", 2000}} {
		if _, err := env.mgr.ReserveStage(ctx, chat.ID, tc.name, tc.pos); err != nil {
			t.Fatalf("ReserveStage %s: %v", tc.name, err)
		}
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "alpha", "cand"); err != nil {
		t.Fatal(err)
	}
	stages := env.mgr.Stages(chat.ID)
	if len(stages) != 3 || stages[0].Stage != "zeta" || stages[1].Stage != "alpha" || stages[2].Stage != "mid" {
		t.Fatalf("Stages order = %+v, want zeta,alpha,mid", stages)
	}
	if stages[1].Position != 1000 || len(stages[1].Candidates) != 1 || stages[1].Candidates[0] != "cand" || stages[1].Selected != 0 {
		t.Fatalf("alpha snapshot = %+v", stages[1])
	}
	if empty := env.mgr.Stages("missing-chat"); empty == nil || len(empty) != 0 {
		t.Fatalf("Stages missing = %#v, want empty slice", empty)
	}
	if err := env.mgr.DropStages(ctx, chat.ID, "alpha", "unknown", "zeta"); err != nil {
		t.Fatalf("DropStages: %v", err)
	}
	stages = env.mgr.Stages(chat.ID)
	if len(stages) != 1 || stages[0].Stage != "mid" {
		t.Fatalf("Stages after multi-drop = %+v", stages)
	}
	if err := env.mgr.DropStages(ctx, chat.ID, "mid"); err != nil {
		t.Fatalf("DropStages final: %v", err)
	}
	if stages := env.mgr.Stages(chat.ID); len(stages) != 0 {
		t.Fatalf("Stages after full drop = %+v", stages)
	}
}

func TestSettleAndFlushDoNotHoldManagerMutexAcrossBlockedTx(t *testing.T) {
	env := newChatEnvWithDebounce(t, 5*time.Second)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "LockTx"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000); err != nil {
		t.Fatal(err)
	}
	path, err := env.store.Path(chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	contentDB, err := storage.Open(ctx, path, storage.Chat)
	if err != nil {
		t.Fatalf("open contention handle: %v", err)
	}
	defer func() { _ = contentDB.Close() }()

	waitSessionHeld := func() {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			env.store.mu.Lock()
			e := env.store.entries[chat.ID]
			held := e != nil && len(e.sem) == 1
			env.store.mu.Unlock()
			if held {
				return
			}
			time.Sleep(time.Millisecond)
		}
		t.Fatal("chat session lock was not held")
	}
	blockWrites := func() (release func()) {
		locked := make(chan struct{})
		releaseCh := make(chan struct{})
		doneCh := make(chan error, 1)
		go func() {
			doneCh <- contentDB.Write(ctx, func(tx storage.Tx) error {
				close(locked)
				<-releaseCh
				return nil
			})
		}()
		<-locked
		var once sync.Once
		return func() {
			once.Do(func() {
				close(releaseCh)
				if err := <-doneCh; err != nil {
					t.Errorf("blocked write: %v", err)
				}
			})
		}
	}
	assertLockFree := func(name string, release func()) {
		t.Helper()
		time.Sleep(25 * time.Millisecond)
		stateCh := make(chan struct{})
		go func() {
			env.mgr.StageState(chat.ID, "main")
			close(stateCh)
		}()
		select {
		case <-stateCh:
		case <-time.After(300 * time.Millisecond):
			release()
			t.Fatalf("%s blocked StageState: m.mu held across blocked transaction", name)
		}
	}

	release := blockWrites()
	type settleResult struct {
		row       Row
		committed bool
		err       error
	}
	settleDone := make(chan settleResult, 1)
	go func() {
		row, committed, serr := env.mgr.SettleStage(ctx, chat.ID, "main", StageCommitInput{
			Text: "settled", Role: "assistant", Meta: RowMeta{Phase: "reply"},
		})
		settleDone <- settleResult{row, committed, serr}
	}()
	waitSessionHeld()
	assertLockFree("SettleStage", release)
	release()
	res := <-settleDone
	if res.err != nil || !res.committed || res.row.Text != "settled" {
		t.Fatalf("settle result = %+v", res)
	}
	if got := env.chatRowInDB(chat.ID, res.row.ID); got.Text != "settled" {
		t.Fatalf("settled row = %+v", got)
	}

	// Dirty selection flush also runs its transaction without holding m.mu.
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "flushed"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 1); err != nil {
		t.Fatal(err)
	}
	release2 := blockWrites()
	flushDone := make(chan error, 1)
	go func() { flushDone <- env.mgr.FlushSelections(ctx, chat.ID) }()
	waitSessionHeld()
	assertLockFree("FlushSelections", release2)
	release2()
	if err := recvErr(t, flushDone); err != nil {
		t.Fatalf("FlushSelections: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, res.row.ID); got.Text != "flushed" {
		t.Fatalf("flushed row = %+v", got)
	}
}

func TestManagerCloseAndOverlayVanishOnDelete(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Gone"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000); err != nil {
		t.Fatal(err)
	}
	if _, err := env.mgr.AddStageCandidate(ctx, chat.ID, "main", "cand"); err != nil {
		t.Fatal(err)
	}
	if err := env.mgr.BeginLiveAction(ctx, chat.ID, LiveAction{ID: "act", JobID: "job", Kind: "reply"}); err != nil {
		t.Fatal(err)
	}
	// Delete is refused while live.
	if err := env.mgr.Delete(ctx, chat.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Delete with live action err = %v", err)
	}
	env.mgr.ReleaseLiveAction(chat.ID, "act")
	if err := env.mgr.Delete(ctx, chat.ID, 1); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, ok := env.mgr.StageState(chat.ID, "main"); ok {
		t.Fatal("Delete left overlay stage state")
	}
	if _, ok := env.mgr.LiveActionState(chat.ID); ok {
		t.Fatal("Delete left live action state")
	}
	if _, err := env.mgr.SelectCandidate(ctx, chat.ID, "main", 0); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("select on deleted chat err = %v", err)
	}
}
