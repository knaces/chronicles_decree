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
	if stage.Position != 1000 {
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
	if err != nil || stage.Position != 1000 {
		t.Fatalf("re-reserve = %+v, %v", stage, err)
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
	if _, ok := env.mgr.StageState(chat.ID, "main"); ok {
		t.Fatal("committed stage kept its reservation")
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

	// Settling a stage that already committed: empty is a no-op, text is refused.
	if _, committed, err := env.mgr.SettleStage(ctx, chat.ID, "main", StageCommitInput{Role: "assistant"}); err != nil || committed {
		t.Fatalf("empty settle after commit = %v, %v", committed, err)
	}
	if _, _, err := env.mgr.SettleStage(ctx, chat.ID, "main", StageCommitInput{Text: "again"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("second settle err = %v, want validation", err)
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

func TestLiveActionGuardsAndOwnerBypass(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Guard"})
	u := env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	a := env.commitVariants(chat.ID, 1000, "alt", "a")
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
	_, err = env.mgr.SelectVariant(ctx, chat.ID, a.ID, 1, 0)
	assertConflict("SelectVariant", err)
	_, err = env.mgr.RemoveVariant(ctx, chat.ID, a.ID, 1, 0)
	assertConflict("RemoveVariant", err)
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
	if _, err := env.mgr.SelectVariant(ownerCtx, chat.ID, a.ID, 2, 0); err != nil {
		t.Fatalf("owner SelectVariant: %v", err)
	}

	// Release is idempotent and re-enables normal mutations.
	if _, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 3, "still blocked"); !apperr.Is(err, apperr.CodeConflict) {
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
	if _, err := env.mgr.EditRow(ctx, chat.ID, a.ID, 3, "after release"); err != nil {
		t.Fatalf("EditRow after release: %v", err)
	}
}

func TestStageReserveDropSerializeThroughChatSession(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Serialize"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	held, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire held: %v", err)
	}
	addDone := make(chan error, 1)
	go func() {
		_, aerr := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000)
		addDone <- aerr
	}()
	waitEntryRefs(t, env.store, chat.ID, 2)
	select {
	case err := <-addDone:
		held.Release()
		t.Fatalf("ReserveStage returned while session held: %v", err)
	default:
	}
	held.Release()
	if err := recvErr(t, addDone); err != nil {
		t.Fatalf("ReserveStage after release: %v", err)
	}
	if stage, ok := env.mgr.StageState(chat.ID, "main"); !ok || stage.Position != 1000 {
		t.Fatalf("stage after reserve = %+v ok=%v", stage, ok)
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

	// Missing chat returns typed NotFound for reserve; drop is idempotent nil.
	if _, err := env.mgr.ReserveStage(ctx, "missing-chat", "main", 1000); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ReserveStage missing chat err = %v, want not_found", err)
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
	if _, err := env.mgr.ReserveStage(ctx, ghost.ID, "main", 1000); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("ReserveStage missing file err = %v, want not_found", err)
	}
	if err := env.mgr.DropStages(ctx, ghost.ID, "main", "other"); err != nil {
		t.Fatalf("DropStages missing file err = %v, want nil", err)
	}
	if fileExists(ghostPath) {
		t.Fatal("stage reserve/drop recreated a missing chat database file")
	}

	// Closed manager returns Busy and a closed store surfaces the closed error.
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("ReserveStage closed manager err = %v, want busy", err)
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
	stages := env.mgr.Stages(chat.ID)
	if len(stages) != 3 || stages[0].Stage != "zeta" || stages[1].Stage != "alpha" || stages[2].Stage != "mid" {
		t.Fatalf("Stages order = %+v, want zeta,alpha,mid", stages)
	}
	if stages[1].Position != 1000 {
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

func TestSettleAndSelectDoNotHoldManagerMutexAcrossBlockedTx(t *testing.T) {
	env := newChatEnv(t)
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
			PriorVariants: map[string][]string{"main": {"earlier"}},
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

	// Variant selection also runs its transaction without holding m.mu.
	release2 := blockWrites()
	selectDone := make(chan error, 1)
	go func() {
		selectDone <- func() error {
			_, err := env.mgr.SelectVariant(ctx, chat.ID, res.row.ID, res.row.Revision, 0)
			return err
		}()
	}()
	waitSessionHeld()
	assertLockFree("SelectVariant", release2)
	release2()
	if err := recvErr(t, selectDone); err != nil {
		t.Fatalf("SelectVariant: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, res.row.ID); got.Text != "earlier" {
		t.Fatalf("selected row = %+v", got)
	}
}

func TestStageReservationVanishesOnDeleteAndClose(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Gone"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "u", Position: posPtr(0)})
	if _, err := env.mgr.ReserveStage(ctx, chat.ID, "main", 1000); err != nil {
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

	other := env.createChat(CreateInput{Name: "Closed"})
	if _, err := env.mgr.ReserveStage(ctx, other.ID, "main", 1000); err != nil {
		t.Fatal(err)
	}
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
	if _, ok := env.mgr.StageState(other.ID, "main"); ok {
		t.Fatal("Close left a stage reservation")
	}
}
