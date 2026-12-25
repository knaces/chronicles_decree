package generation

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/storage"
)

func TestReplayResolvesBeforePartyGateValidation(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	if err := env.chats.RegisterSettingKeys(party.SettingKeys()...); err != nil {
		t.Fatalf("register party keys: %v", err)
	}
	chatID := env.newChat("replay-party")
	owner := chatOwner(chatID)

	first := env.mustSubmit(SubmitRequest{
		Owner: owner, Type: "party", Payload: json.RawMessage(`{}`), IdempotencyKey: "party-replay",
	})
	if first.Replay || first.Action.ID == "" {
		t.Fatalf("first party submit = %+v", first)
	}
	settings, err := env.chats.GetSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := env.chats.PatchSettings(ctx, chatID, settings.Revision, map[string]any{"party.enabled": false}, nil); err != nil {
		t.Fatalf("disable party: %v", err)
	}
	// New submissions are rejected by the party gate.
	if err := env.submitErr(SubmitRequest{
		Owner: owner, Type: "party", Payload: json.RawMessage(`{}`), IdempotencyKey: "party-new",
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("new party submit after disable err = %v, want validation", err)
	}
	// Replaying the same key/body resolves before the party gate and returns
	// the stored action.
	replay, err := env.mgr.Submit(ctx, SubmitRequest{
		Owner: owner, Type: "party", Payload: json.RawMessage(`{}`), IdempotencyKey: "party-replay",
	})
	if err != nil {
		t.Fatalf("replay after disabling party: %v", err)
	}
	if !replay.Replay || replay.Action.ID != first.Action.ID {
		t.Fatalf("replay result = %+v, want replay of %s", replay, first.Action.ID)
	}
}

func TestDuplicateQueuedImageTargetConflict(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 1
	settings.MaxGlobalJobs = 10
	settings.MaxChatJobs = 10
	entered := make(chan struct{}, 1)
	release := make(chan struct{})
	defer close(release)
	env := newTestEnv(t, envConfig{
		settings: &settings,
		targetLockResolver: func(ctx context.Context, tx storage.Tx, owner Owner, typ string, payload map[string]any) (TargetLock, bool, error) {
			if owner.Kind == OwnerChat && typ == "image" {
				return TargetLock{ChatID: owner.ID, Type: "image"}, true, nil
			}
			return TargetLock{}, false, nil
		},
	})
	if err := env.mgr.RegisterExecutor(KindGuided, funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		select {
		case entered <- struct{}{}:
		default:
		}
		select {
		case <-release:
			return map[string]any{"ok": true}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})); err != nil {
		t.Fatalf("RegisterExecutor guided: %v", err)
	}
	// Occupy the single API slot with a blocked guided job.
	guided := env.mustSubmit(SubmitRequest{
		Owner: Owner{Kind: OwnerGuided}, Type: "card",
		Payload: json.RawMessage(`{"kind":"universe","brief":"b"}`), IdempotencyKey: "guided-block",
	})
	if guided.Action.ID == "" {
		t.Fatal("guided action missing id")
	}
	env.waitFor("guided job started", func() bool {
		select {
		case <-entered:
			return true
		default:
			return false
		}
	})

	chatID := env.newChat("dup-image")
	owner := chatOwner(chatID)
	// First image action is queued behind the occupied API slot.
	img1 := env.mustSubmit(SubmitRequest{
		Owner: owner, Type: "image", Payload: json.RawMessage(`{"mode":"raw","prompt":"cat"}`), IdempotencyKey: "img-1",
	})
	if img1.Action.State != stateQueued || img1.JobID != "" {
		t.Fatalf("first image action = %+v, want queued", img1.Action)
	}
	// Second queued action with the same target lock is refused naming the
	// queued live action (not only running jobs).
	err := env.submitErr(SubmitRequest{
		Owner: owner, Type: "image", Payload: json.RawMessage(`{"mode":"raw","prompt":"dog"}`), IdempotencyKey: "img-2",
	})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate queued image target err = %v, want conflict", err)
	}
	ae, _ := apperr.From(err)
	if ae.Details["action_id"] != img1.Action.ID || ae.Details["job_id"] != "" || ae.Details["kind"] != "image" {
		t.Fatalf("duplicate target conflict details = %#v", ae.Details)
	}
}

func TestCancelAfterResultDoesNotRelabelDone(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	chatID := env.newChat("cancel-race")
	owner := chatOwner(chatID)
	var actionID string
	var hookOnce sync.Once
	env.mgr.beforeFinishHook = func() {
		hookOnce.Do(func() {
			env.mgr.mu.Lock()
			env.mgr.cancelApplied[actionID] = true
			rec := env.mgr.actions[actionID]
			var cancel context.CancelFunc
			if rec != nil {
				if j := env.mgr.jobsByAction[actionID]; j != nil {
					cancel = j.cancel
				}
			}
			env.mgr.mu.Unlock()
			if cancel != nil {
				cancel()
			}
		})
	}
	res := env.mustSubmit(SubmitRequest{
		Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "race-done",
	})
	actionID = res.Action.ID
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(context.Background(), owner, res.Action.ID)
		return err == nil && isTerminalActionState(act.State)
	})
	act, err := env.mgr.GetAction(context.Background(), owner, res.Action.ID)
	if err != nil {
		t.Fatalf("GetAction: %v", err)
	}
	if act.State != stateDone {
		t.Fatalf("terminal action state = %q, want done (cancel after result must not relabel)", act.State)
	}
	view, err := env.mgr.GetJob(context.Background(), res.JobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.State != stateDone {
		t.Fatalf("job view state = %q, want done", view.State)
	}
}

func TestLiveActionRegisteredBeforeStartAndReleasedAfterTerminal(t *testing.T) {
	gate := newGateRunner(true)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	chatID := env.newChat("live-window")
	owner := chatOwner(chatID)
	row, err := env.chats.AppendRow(context.Background(), chatID, chat.RowInput{
		Role: "user", Text: "seed",
	})
	if err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	row2, err := env.chats.AppendRow(context.Background(), chatID, chat.RowInput{
		Role: "assistant", Text: "after",
	})
	if err != nil {
		t.Fatalf("AppendRow 2: %v", err)
	}
	// Submit registers the chat live action synchronously before the job
	// goroutine runs, so an immediate REST mutation is refused.
	res := env.mustSubmit(SubmitRequest{
		Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hello"}`), IdempotencyKey: "live-1",
	})
	live, ok := env.chats.LiveActionState(chatID)
	if !ok || live.ID != res.Action.ID || live.JobID != res.JobID {
		t.Fatalf("live action after Submit = %+v ok=%v, want action %s job %s", live, ok, res.Action.ID, res.JobID)
	}
	if _, err := env.chats.EditRow(context.Background(), chatID, row.ID, 1, "blocked"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("REST edit during startup err = %v, want conflict", err)
	}
	if err := env.chats.DeleteRow(context.Background(), chatID, row.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("REST delete during startup err = %v, want conflict", err)
	}
	if _, err := env.chats.MoveRow(context.Background(), chatID, row.ID, "", row2.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("REST move during startup err = %v, want conflict", err)
	}
	if _, err := env.chats.SelectVariant(context.Background(), chatID, row.ID, 1, 0); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("REST select during startup err = %v, want conflict", err)
	}

	// While the durable terminal write runs (inside finishJob, before the
	// terminal event/state), the live action is still registered and REST
	// mutations are refused; it is released after terminalization.
	hookCalls := int32(0)
	env.mgr.terminalWriteHook = func(ctx context.Context, owner Owner, id string, revision int64, state, outcomeJSON string, now int64) (bool, error) {
		if atomic.AddInt32(&hookCalls, 1) == 1 {
			if l, ok := env.chats.LiveActionState(chatID); !ok || l.ID != res.Action.ID {
				return false, errors.New("live action released before durable terminal write")
			}
			if _, err := env.chats.EditRow(context.Background(), chatID, row.ID, 1, "blocked-at-terminal"); !apperr.Is(err, apperr.CodeConflict) {
				return false, errors.New("REST edit allowed before terminal write: " + err.Error())
			}
		}
		var matched bool
		werr := env.mgr.ownerWrite(ctx, owner, func(tx storage.Tx) error {
			ok, err := markActionTerminalTx(ctx, tx, owner, id, revision, state, outcomeJSON, now)
			matched = ok
			return err
		})
		return matched, werr
	}
	// release is a no-op until the runner has been called.
	<-gate.started
	gate.release(0)
	env.waitFor("job done", func() bool {
		act, err := env.mgr.GetAction(context.Background(), owner, res.Action.ID)
		return err == nil && isTerminalActionState(act.State)
	})
	if atomic.LoadInt32(&hookCalls) == 0 {
		t.Fatal("terminal write hook not invoked")
	}
	if _, ok := env.chats.LiveActionState(chatID); ok {
		t.Fatal("live action still registered after terminal")
	}
	if _, err := env.chats.EditRow(context.Background(), chatID, row.ID, 1, "allowed"); err != nil {
		t.Fatalf("REST edit after terminal: %v", err)
	}
}

func TestPreStartTerminalActionReplayShape(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	chatID := env.newChat("prestart-shape")
	owner := chatOwner(chatID)
	res := env.mustSubmit(SubmitRequest{
		Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "cancel-noop-shape",
	})
	stream, err := env.mgr.OpenActionStream(ctx, owner, res.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream: %v", err)
	}
	// Pre-start terminal action: synthesized minimal log snapshot + terminal at seq 1.
	seq, ev, data := mustRead(t, env, stream)
	if ev != "snapshot" || seq != 1 {
		t.Fatalf("pre-start frame 1 seq=%d event=%s", seq, ev)
	}
	var snap SnapshotPayload
	decodeInto(t, data, &snap)
	if snap.State != stateDone || snap.LastSeq != 1 {
		t.Fatalf("pre-start snapshot = %+v", snap)
	}
	seq, ev, _ = mustRead(t, env, stream)
	if ev != "job_done" || seq != 1 {
		t.Fatalf("pre-start terminal seq=%d event=%s", seq, ev)
	}
	expectEOF(t, env, stream)
	stream.Close()
}

func TestAllowDBDefaultAndDocContract(t *testing.T) {
	// actions.toggles.db absent -> true; explicit false disables.
	if !allowDBFor(chat.Settings{Values: map[string]any{}}, "send") {
		t.Fatal("absent actions.toggles.db should allow <db>")
	}
	if allowDBFor(chat.Settings{Values: map[string]any{chat.SettingActionsDB: false}}, "send") {
		t.Fatal("explicit false should disable <db>")
	}
	if !allowDBFor(chat.Settings{Values: map[string]any{chat.SettingActionsDB: true}}, "send") {
		t.Fatal("explicit true should allow <db>")
	}
	if allowDBFor(chat.Settings{Values: map[string]any{}}, "party") {
		t.Fatal("party operation must never allow <db>")
	}
}

func TestRestartReconcileSkipsMissingChat(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	chatID := "ghost-chat-missing"
	now := env.clock.Now().UnixMilli()
	if err := env.db.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(),
			`INSERT INTO chat (id, name, created_at, updated_at, revision) VALUES (?, ?, ?, ?, 1)`,
			chatID, "Ghost", now, now)
		return err
	}); err != nil {
		t.Fatalf("insert ghost chat row: %v", err)
	}
	path, err := env.store.Path(chatID)
	if err != nil {
		t.Fatalf("store.Path: %v", err)
	}
	if err := env.mgr.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	// Open-time reconciliation must skip the missing chat file instead of
	// materializing it or failing space open.
	env.mgr = env.buildManager()
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("reconcile materialized missing chat db: %v", err)
	}
}

func TestGroupedSectionMatchesResolvedDisplayName(t *testing.T) {
	members := []party.Member{{ID: "1", Name: "", CharacterID: "c1"}, {ID: "2", Name: "Bob"}}
	names := map[string]string{"1": "Alice Resolved"}
	matched, unmatched := party.MapGroupSectionsWithNames(members, names,
		[]party.GroupSection{{Name: "alice resolved", Text: "hi"}, {Name: "Bob", Text: "yo"}})
	if len(unmatched) != 0 || len(matched) != 2 {
		t.Fatalf("matched=%+v unmatched=%+v", matched, unmatched)
	}
	if matched[0].MemberID != "1" || matched[0].Text != "hi" || matched[1].MemberID != "2" {
		t.Fatalf("matched sections = %+v", matched)
	}
	// Stored name still matches when no resolved name is provided.
	m2, _ := party.MapGroupSectionsWithNames([]party.Member{{ID: "3", Name: "Legacy"}}, map[string]string{"3": ""},
		[]party.GroupSection{{Name: "legacy", Text: "x"}})
	if len(m2) != 1 || m2[0].MemberID != "3" {
		t.Fatalf("stored-name fallback matched = %+v", m2)
	}
}

func TestStageNameValidation(t *testing.T) {
	for _, ok := range []string{"main", "party", "party:group", "party:7", "universe:1", "universe:12"} {
		if !validStageName(ok) {
			t.Fatalf("validStageName(%q) = false, want true", ok)
		}
	}
	for _, bad := range []string{"", "bogus", "party:", "universe:0", "universe:x", "universe:01", "main:1", "party:a:b"} {
		if validStageName(bad) {
			t.Fatalf("validStageName(%q) = true, want false", bad)
		}
	}
	if err := validateStagePlans([]stagePlanPayload{{Stage: "main"}, {Stage: "main"}}); err == nil {
		t.Fatal("duplicate stage plan accepted")
	}
	if err := validateStagePlans([]stagePlanPayload{{Stage: "party:1"}}); err != nil {
		t.Fatalf("valid concrete stage plan rejected: %v", err)
	}
	if err := validateStagePlans([]stagePlanPayload{{Stage: "party"}}); err != nil {
		t.Fatalf("valid party alias rejected: %v", err)
	}
	if err := validateStagePlans([]stagePlanPayload{{Stage: "nope"}}); err == nil {
		t.Fatal("unknown stage plan accepted")
	}
}

func TestQueuedNonTextLockBlocksLaterSchedulerCandidate(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 2
	settings.MaxGlobalJobs = 10
	settings.MaxChatJobs = 10
	gate := newGateRunner(true)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{
		settings: &settings,
		textRun:  gate.run,
		targetLockResolver: func(ctx context.Context, tx storage.Tx, owner Owner, typ string, payload map[string]any) (TargetLock, bool, error) {
			if owner.Kind == OwnerChat && typ == "image" {
				return TargetLock{ChatID: owner.ID, Type: "image"}, true, nil
			}
			return TargetLock{}, false, nil
		},
	})
	// Block one slot with a text job; queue two image actions via separate
	// owners (character) sharing a lock? Same owner rejects duplicate queued
	// targets at admission, so verify scheduler waiting rule directly.
	chatA := env.newChat("sched-a")
	env.mustSubmit(SubmitRequest{Owner: chatOwner(chatA), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "sa"})
	env.waitFor("text started", func() bool { return gate.count() == 1 })
	// Manually verify a candidate with target lock equal to a queued action's
	// earlier-seq lock is not started while a different owner holds it.
	// (Admission already refuses duplicates per owner; this guards ordering.)
	recID := "act_manual_lock"
	other := &actionRecord{
		Action: Action{ID: "act_manual_other", Owner: Owner{Kind: OwnerCharacter, ID: "c1"}, Type: "image.generate", Seq: 2, State: stateQueued},
		Kind:   KindEntityImage, TargetLock: TargetLock{ChatID: chatA, Type: "image"},
	}
	env.mgr.mu.Lock()
	env.mgr.actions[recID] = &actionRecord{
		Action: Action{ID: recID, Owner: chatOwner(chatA), Type: "image", Seq: 1, State: stateQueued},
		Kind:   KindImage, TargetLock: TargetLock{ChatID: chatA, Type: "image"},
	}
	env.mgr.actions[other.ID] = other
	env.mgr.mu.Unlock()
	// tryStartCandidate for the later action must not start while the earlier
	// queued lock holder exists.
	cand := scheduleCandidate{rec: other, owner: other.Owner, id: other.ID, priority: 2, targetLock: other.TargetLock}
	if env.mgr.tryStartCandidate(context.Background(), cand, AdmissionHint{}, settings) {
		t.Fatal("scheduler started later conflicting queued target")
	}
}

func TestConcurrentSubmitFinishCancelAndRestMutations(t *testing.T) {
	gate := newGateRunner(true)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	ctx := context.Background()
	chatID := env.newChat("race-chat")
	owner := chatOwner(chatID)
	seedA, err := env.chats.AppendRow(ctx, chatID, chat.RowInput{Role: "user", Text: "seed a"})
	if err != nil {
		t.Fatalf("seed A: %v", err)
	}
	seedB, err := env.chats.AppendRow(ctx, chatID, chat.RowInput{Role: "assistant", Text: "seed b", Meta: chat.RowMeta{Phase: "reply"}})
	if err != nil {
		t.Fatalf("seed B: %v", err)
	}
	for i := 0; i < 12; i++ {
		baseCalls := gate.count()
		res, err := env.mgr.Submit(ctx, SubmitRequest{
			Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"msg"}`), IdempotencyKey: "race-key-" + string(rune('a'+i)),
		})
		if err != nil {
			// A prior successor may still be active; wait for idle and retry.
			env.waitFor("idle before iteration", func() bool {
				active, aerr := env.mgr.ListActiveActions(ctx, owner)
				return aerr == nil && len(active) == 0
			})
			res = env.mustSubmit(SubmitRequest{
				Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"msg"}`), IdempotencyKey: "race-key-" + string(rune('a'+i+100)),
			})
		}
		env.waitFor("job started", func() bool { return gate.count() > baseCalls })
		var wg sync.WaitGroup
		run := func(fn func()) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				fn()
			}()
		}
		run(func() { _, _ = env.chats.EditRow(ctx, chatID, seedA.ID, 1, "edited") })
		run(func() { _, _ = env.chats.MoveRow(ctx, chatID, seedB.ID, seedA.ID, "") })
		run(func() { _ = env.chats.DeleteRow(ctx, chatID, seedB.ID, 1) })
		run(func() { _, _ = env.chats.SelectVariant(ctx, chatID, seedA.ID, 1, 0) })
		run(func() {
			_, _ = env.mgr.Submit(ctx, SubmitRequest{
				Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "race-cancel-" + string(rune('a'+i)),
			})
		})
		run(func() {
			_, _ = env.mgr.Submit(ctx, SubmitRequest{
				Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"concurrent"}`), IdempotencyKey: "race-dup-" + string(rune('a'+i)),
			})
		})
		wg.Wait()
		deadline := time.Now().Add(3 * time.Second)
		for {
			gate.releaseAll()
			active, aerr := env.mgr.ListActiveActions(ctx, owner)
			running := len(env.mgr.ActiveJobsForOwner(owner))
			if aerr == nil && len(active) == 0 && running == 0 {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("timed out waiting for job terminal (active=%d running=%d)", len(active), running)
			}
			time.Sleep(2 * time.Millisecond)
		}
		_ = res
		// Re-seed editable/movable rows if they were removed by concurrent rest ops.
		if _, err := env.chats.EditRow(ctx, chatID, seedA.ID, 1, "edited"); err != nil {
			// The row may have been deleted or its revision changed; reseed as needed.
			rows, rerr := env.chats.AllRows(ctx, chatID)
			if rerr == nil && len(rows) == 0 {
				if _, aerr := env.chats.AppendRow(ctx, chatID, chat.RowInput{Role: "user", Text: "seed a"}); aerr != nil {
					t.Fatalf("reseed row A: %v", aerr)
				}
				if _, aerr := env.chats.AppendRow(ctx, chatID, chat.RowInput{Role: "assistant", Text: "seed b", Meta: chat.RowMeta{Phase: "reply"}}); aerr != nil {
					t.Fatalf("reseed row B: %v", aerr)
				}
			}
		}
	}
}
