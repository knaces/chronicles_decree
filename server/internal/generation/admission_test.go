package generation

import (
	"context"
	"encoding/json"
	"sync"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func chatActionCount(t *testing.T, env *testEnv, chatID string) int {
	t.Helper()
	ctx := context.Background()
	sess, err := env.store.AcquireExisting(ctx, chatID)
	if err != nil {
		t.Fatalf("acquire chat %s: %v", chatID, err)
	}
	defer sess.Release()
	var n int
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_action`).Scan(&n)
	})
	if err != nil {
		t.Fatalf("count chat_action: %v", err)
	}
	return n
}

func ownerActionCount(t *testing.T, env *testEnv, owner Owner) int {
	t.Helper()
	ctx := context.Background()
	var n int
	err := env.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM owner_action WHERE owner_kind = ? AND owner_id = ?`,
			string(owner.Kind), owner.ID).Scan(&n)
	})
	if err != nil {
		t.Fatalf("count owner_action: %v", err)
	}
	return n
}

func registerQuickExecutor(t *testing.T, env *testEnv, kind JobKind, outcome map[string]any) {
	t.Helper()
	exec := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		return outcome, nil
	})
	if err := env.mgr.RegisterExecutor(kind, exec); err != nil {
		t.Fatalf("RegisterExecutor %s: %v", kind, err)
	}
}

func TestValidateActionRejectsBeforeAdmission(t *testing.T) {
	ctx := context.Background()
	var (
		calls     int
		gotOwner  Owner
		gotType   string
		gotMap    map[string]any
		reject    = true
		validator = func(ctx context.Context, owner Owner, typ string, payload map[string]any) error {
			calls++
			gotOwner = owner
			gotType = typ
			gotMap = payload
			if reject {
				return apperr.Validation("invalid image request", "rejected by validator")
			}
			return nil
		}
	)
	env := newTestEnv(t, envConfig{validateAction: validator})
	registerQuickExecutor(t, env, KindImage, map[string]any{"ok": true})
	chatID := env.newChat("admission")
	owner := chatOwner(chatID)

	req := SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"a cat","width":1e3}`),
		IdempotencyKey: "img-1",
	}
	_, err := env.mgr.Submit(ctx, req)
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("validator rejection err = %v, want validation", err)
	}
	if ae, _ := apperr.From(err); ae == nil || ae.Message != "invalid image request" || ae.Details["detail"] != "rejected by validator" {
		t.Fatalf("validator rejection err = %v, want validator error details", err)
	}
	if calls != 1 {
		t.Fatalf("validator calls = %d, want 1", calls)
	}
	if gotOwner != owner || gotType != "image" {
		t.Fatalf("validator args owner=%+v type=%q", gotOwner, gotType)
	}
	if gotMap["mode"] != "raw" || gotMap["prompt"] != "a cat" || gotMap["width"] != float64(1000) {
		t.Fatalf("validator payload map = %+v", gotMap)
	}
	if n := chatActionCount(t, env, chatID); n != 0 {
		t.Fatalf("chat_action rows after rejection = %d, want 0", n)
	}
	if n := ownerActionCount(t, env, owner); n != 0 {
		t.Fatalf("owner_action rows after rejection = %d, want 0", n)
	}
	if jobs := env.mgr.ActiveJobsForOwner(owner); len(jobs) != 0 {
		t.Fatalf("active jobs after rejection = %+v", jobs)
	}
	env.mgr.mu.Lock()
	jobCount := len(env.mgr.jobs)
	actionCount := len(env.mgr.actions)
	env.mgr.mu.Unlock()
	if jobCount != 0 || actionCount != 0 {
		t.Fatalf("in-memory state after rejection: jobs=%d actions=%d", jobCount, actionCount)
	}

	// The rejected submission consumed no seq; the same key succeeds at seq 1.
	reject = false
	res := env.mustSubmit(req)
	if res.Replay || res.Action.Seq != 1 {
		t.Fatalf("retry after rejection = %+v, want new action at seq 1", res)
	}
	env.waitFor("image action done", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
		return err == nil && act.State == stateDone
	})
	if calls != 2 {
		t.Fatalf("validator calls after retry = %d, want 2", calls)
	}
}

func TestValidateActionReplaySkipsValidation(t *testing.T) {
	ctx := context.Background()
	var (
		mu    sync.Mutex
		calls int
	)
	env := newTestEnv(t, envConfig{validateAction: func(ctx context.Context, owner Owner, typ string, payload map[string]any) error {
		mu.Lock()
		calls++
		mu.Unlock()
		return nil
	}})
	registerQuickExecutor(t, env, KindImage, map[string]any{"ok": true})
	chatID := env.newChat("replay")
	owner := chatOwner(chatID)
	callCount := func() int {
		mu.Lock()
		defer mu.Unlock()
		return calls
	}

	first := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"a cat","width":1e3}`),
		IdempotencyKey: "k1",
	})
	if first.Replay || callCount() != 1 {
		t.Fatalf("first submit replay=%v calls=%d", first.Replay, callCount())
	}

	// Canonical-equivalent duplicate replays without re-validating.
	replay := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"width":1000.0,"prompt":"a cat","mode":"raw"}`),
		IdempotencyKey: "k1",
	})
	if !replay.Replay || replay.Action.ID != first.Action.ID {
		t.Fatalf("replay result = %+v, want replay %s", replay, first.Action.ID)
	}
	if callCount() != 1 {
		t.Fatalf("validator calls after replay = %d, want 1", callCount())
	}

	// Conflicting body resolves before validation too.
	conflictErr := env.submitErr(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"a dog"}`),
		IdempotencyKey: "k1",
	})
	if !apperr.Is(conflictErr, apperr.CodeIdempotencyConflict) {
		t.Fatalf("conflict err = %v, want idempotency_conflict", conflictErr)
	}
	if callCount() != 1 {
		t.Fatalf("validator calls after conflict = %d, want 1", callCount())
	}

	env.waitFor("image action done", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, first.Action.ID)
		return err == nil && act.State == stateDone
	})
	terminalReplay := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"a cat","width":1e3}`),
		IdempotencyKey: "k1",
	})
	if !terminalReplay.Replay || terminalReplay.Action.ID != first.Action.ID {
		t.Fatalf("terminal replay = %+v, want replay %s", terminalReplay, first.Action.ID)
	}
	if callCount() != 1 {
		t.Fatalf("validator calls after terminal replay = %d, want 1", callCount())
	}

	env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"a bird"}`),
		IdempotencyKey: "k2",
	})
	if callCount() != 2 {
		t.Fatalf("validator calls after new key = %d, want 2", callCount())
	}
}

func TestValidateActionOrderAndNil(t *testing.T) {
	t.Run("nil validator unchanged", func(t *testing.T) {
		env := newTestEnv(t, envConfig{})
		registerQuickExecutor(t, env, KindImage, map[string]any{"ok": true})
		chatID := env.newChat("nil-validator")
		owner := chatOwner(chatID)
		req := SubmitRequest{
			Owner:          owner,
			Type:           "image",
			Payload:        json.RawMessage(`{"mode":"raw","prompt":"a cat"}`),
			IdempotencyKey: "nil-1",
		}
		first := env.mustSubmit(req)
		if first.Replay || first.Action.ID == "" || first.Action.Seq != 1 {
			t.Fatalf("nil validator first submit = %+v", first)
		}
		replay := env.mustSubmit(req)
		if !replay.Replay || replay.Action.ID != first.Action.ID {
			t.Fatalf("nil validator replay = %+v", replay)
		}
	})

	t.Run("validation precedes queue limits and replay", func(t *testing.T) {
		settings := defaultProfileSettings()
		settings.APISlots = 4
		settings.MaxChatJobs = 1
		settings.MaxGlobalJobs = 10
		gate := newGateRunner(false)
		defer gate.releaseAll()
		var (
			mu     sync.Mutex
			calls  int
			reject bool
		)
		env := newTestEnv(t, envConfig{
			settings: &settings,
			textRun:  gate.run,
			validateAction: func(ctx context.Context, owner Owner, typ string, payload map[string]any) error {
				mu.Lock()
				calls++
				r := reject
				mu.Unlock()
				if r {
					return apperr.Validation("rejected", "validator")
				}
				return nil
			},
		})
		chatID := env.newChat("order")
		owner := chatOwner(chatID)
		callCount := func() int {
			mu.Lock()
			defer mu.Unlock()
			return calls
		}
		setReject := func(v bool) {
			mu.Lock()
			reject = v
			mu.Unlock()
		}

		first := env.mustSubmit(SubmitRequest{
			Owner:          owner,
			Type:           "send",
			Payload:        json.RawMessage(`{"text":"hello"}`),
			IdempotencyKey: "s1",
		})
		if first.Replay || callCount() != 1 {
			t.Fatalf("first send replay=%v calls=%d", first.Replay, callCount())
		}

		// Validator rejection wins over queue_full when the queue is full.
		setReject(true)
		err := env.submitErr(SubmitRequest{
			Owner:          owner,
			Type:           "continue",
			Payload:        json.RawMessage(`{}`),
			IdempotencyKey: "c1",
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("validation-vs-queue error = %v, want validation", err)
		}

		// Replay still succeeds without invoking the rejecting validator.
		replay := env.mustSubmit(SubmitRequest{
			Owner:          owner,
			Type:           "send",
			Payload:        json.RawMessage(`{"text":"hello"}`),
			IdempotencyKey: "s1",
		})
		if !replay.Replay || replay.Action.ID != first.Action.ID {
			t.Fatalf("replay under rejecting validator = %+v", replay)
		}
		if callCount() != 2 {
			t.Fatalf("calls after replay = %d, want 2", callCount())
		}

		// With validation passing, the queue limit still applies.
		setReject(false)
		err = env.submitErr(SubmitRequest{
			Owner:          owner,
			Type:           "continue",
			Payload:        json.RawMessage(`{}`),
			IdempotencyKey: "c2",
		})
		if !apperr.Is(err, apperr.CodeQueueFull) {
			t.Fatalf("queue limit err = %v, want queue_full", err)
		}
	})

	t.Run("checks run before validator", func(t *testing.T) {
		calls := 0
		env := newTestEnv(t, envConfig{
			ownerExists: func(ctx context.Context, owner Owner) error {
				return apperr.NotFound("owner not found")
			},
			validateAction: func(ctx context.Context, owner Owner, typ string, payload map[string]any) error {
				calls++
				return nil
			},
		})
		chatID := env.newChat("checks-first")
		owner := chatOwner(chatID)
		if err := env.submitErr(SubmitRequest{Owner: owner, Type: "continue", Payload: json.RawMessage(`{}`), IdempotencyKey: " "}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("blank key err = %v, want validation", err)
		}
		if err := env.submitErr(SubmitRequest{Owner: owner, Type: "image", Payload: json.RawMessage(`{"mode":"zoom"}`), IdempotencyKey: "k1"}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("bad payload err = %v, want validation", err)
		}
		if err := env.submitErr(SubmitRequest{Owner: owner, Type: "continue", Payload: json.RawMessage(`{}`), IdempotencyKey: "k2"}); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("missing owner err = %v, want not_found", err)
		}
		if calls != 0 {
			t.Fatalf("validator calls before checks pass = %d, want 0", calls)
		}
	})
}

func TestReplaceExecutor(t *testing.T) {
	ctx := context.Background()
	env := newTestEnv(t, envConfig{})
	guided := Owner{Kind: OwnerGuided}
	execOne := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		return map[string]any{"version": "one"}, nil
	})
	execTwo := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		return map[string]any{"version": "two"}, nil
	})

	if err := env.mgr.ReplaceExecutor("  ", execOne); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank kind err = %v, want validation", err)
	}
	if err := env.mgr.ReplaceExecutor(KindGuided, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("nil executor err = %v, want validation", err)
	}
	if err := env.mgr.RegisterExecutor(KindGuided, execOne); err != nil {
		t.Fatalf("RegisterExecutor: %v", err)
	}
	if err := env.mgr.RegisterExecutor(KindGuided, execTwo); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate RegisterExecutor err = %v, want validation", err)
	}

	runGuided := func(key string) Action {
		res := env.mustSubmit(SubmitRequest{
			Owner:          guided,
			Type:           "card",
			Payload:        json.RawMessage(`{"kind":"universe","brief":"world"}`),
			IdempotencyKey: key,
		})
		var out Action
		env.waitFor("guided action done", func() bool {
			act, err := env.mgr.GetAction(ctx, guided, res.Action.ID)
			if err != nil || act.State != stateDone {
				return false
			}
			out = act
			return true
		})
		return out
	}

	first := runGuided("g-one")
	if first.Outcome["version"] != "one" {
		t.Fatalf("first guided outcome = %+v, want one", first.Outcome)
	}
	if err := env.mgr.ReplaceExecutor(KindGuided, execTwo); err != nil {
		t.Fatalf("ReplaceExecutor: %v", err)
	}
	second := runGuided("g-two")
	if second.Outcome["version"] != "two" {
		t.Fatalf("second guided outcome = %+v, want two", second.Outcome)
	}

	// ReplaceExecutor also registers when the kind has no executor yet.
	chatID := env.newChat("replace-image")
	owner := chatOwner(chatID)
	execThree := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		return map[string]any{"version": "three"}, nil
	})
	if err := env.mgr.ReplaceExecutor(KindImage, execThree); err != nil {
		t.Fatalf("ReplaceExecutor absent kind: %v", err)
	}
	res := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "image",
		Payload:        json.RawMessage(`{"mode":"raw","prompt":"cat"}`),
		IdempotencyKey: "img-one",
	})
	var imgAct Action
	env.waitFor("image action done", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
		if err != nil || act.State != stateDone {
			return false
		}
		imgAct = act
		return true
	})
	if imgAct.Outcome["version"] != "three" {
		t.Fatalf("image outcome = %+v, want three", imgAct.Outcome)
	}
}
