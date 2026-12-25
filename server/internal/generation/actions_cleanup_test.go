package generation

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func insertOwnerActionRow(t *testing.T, env *testEnv, id string, owner Owner, typ, payload string) {
	t.Helper()
	ctx := context.Background()
	now := env.clock.Now().UnixMilli()
	err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, payload_json, state, seq, job_id, outcome_json, created_at, updated_at, terminal_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			id, string(owner.Kind), owner.ID, id+"-key", "hash", typ, payload, "done", 1, "", "{}", now, now, now, 1)
		return err
	})
	if err != nil {
		t.Fatalf("insert owner_action %s: %v", id, err)
	}
}

func countOwnerActions(t *testing.T, env *testEnv, where string, args ...any) int {
	t.Helper()
	ctx := context.Background()
	var n int
	err := env.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM owner_action `+where, args...).Scan(&n)
	})
	if err != nil {
		t.Fatalf("count owner_action: %v", err)
	}
	return n
}

func TestOwnerActionCleanupTx(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	insertOwnerActionRow(t, env, "act-char", Owner{Kind: OwnerCharacter, ID: "char1"}, "cancel", `{}`)
	insertOwnerActionRow(t, env, "act-char2", Owner{Kind: OwnerCharacter, ID: "char2"}, "cancel", `{}`)
	insertOwnerActionRow(t, env, "act-uni", Owner{Kind: OwnerUniverse, ID: "world1"}, "cancel", `{}`)
	insertOwnerActionRow(t, env, "act-guided", Owner{Kind: OwnerGuided}, "card", `{}`)

	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		return env.mgr.DeleteOwnerActionsTx(ctx, tx, OwnerCharacter, "char1")
	}); err != nil {
		t.Fatalf("DeleteOwnerActionsTx character: %v", err)
	}
	if n := countOwnerActions(t, env, `WHERE owner_kind = ? AND owner_id = ?`, "character", "char1"); n != 0 {
		t.Fatalf("character actions remaining = %d", n)
	}
	if n := countOwnerActions(t, env, `WHERE owner_kind = ? AND owner_id = ?`, "character", "char2"); n != 1 {
		t.Fatalf("other character actions = %d, want 1", n)
	}
	if n := countOwnerActions(t, env, ``); n != 3 {
		t.Fatalf("total actions after character delete = %d, want 3", n)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		return env.mgr.DeleteOwnerActionsTx(ctx, tx, OwnerUniverse, "world1")
	}); err != nil {
		t.Fatalf("DeleteOwnerActionsTx universe: %v", err)
	}
	if n := countOwnerActions(t, env, `WHERE owner_kind = ?`, "universe"); n != 0 {
		t.Fatalf("universe actions remaining = %d", n)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		return env.mgr.DeleteAllOwnerActionsTx(ctx, tx)
	}); err != nil {
		t.Fatalf("DeleteAllOwnerActionsTx: %v", err)
	}
	if n := countOwnerActions(t, env, ``); n != 0 {
		t.Fatalf("all owner_action rows after reset = %d, want 0", n)
	}

	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		return env.mgr.DeleteOwnerActionsTx(ctx, tx, OwnerChat, "chat1")
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("chat owner cleanup err = %v, want validation", err)
	}
	if err := env.mgr.DeleteAllOwnerActionsTx(ctx, nil); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("nil tx cleanup err = %v, want internal", err)
	}
}

func TestTerminalPersistFailureReconcilesMemory(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	chatID := env.newChat("persist-fail")
	owner := chatOwner(chatID)

	var calls int32
	env.mgr.terminalWriteHook = func(ctx context.Context, owner Owner, id string, revision int64, state, outcomeJSON string, now int64) (bool, error) {
		atomic.AddInt32(&calls, 1)
		return false, errors.New("injected durable write failure")
	}
	res := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "send",
		Payload:        json.RawMessage(`{"text":"hi"}`),
		IdempotencyKey: "persist-fail-1",
	})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	gate.release(0)
	env.waitFor("job terminal error in memory", func() bool {
		view, err := env.mgr.GetJob(context.Background(), res.JobID)
		return err == nil && view.State == stateError
	})
	view, err := env.mgr.GetJob(context.Background(), res.JobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.State != stateError || view.Code != string(apperr.CodeInternal) ||
		!strings.Contains(view.Error, "persist action terminal state failed") {
		t.Fatalf("reconciled job view = %+v, want internal error", view)
	}
	if got := atomic.LoadInt32(&calls); got != 3 {
		t.Fatalf("terminal write attempts = %d, want 3", got)
	}
	log := env.jobLog(res.JobID)
	if len(log) == 0 || log[len(log)-1].event != "error" {
		t.Fatalf("terminal log = %+v, want error terminal event", log)
	}
	var ep ErrorPayload
	decodeInto(t, log[len(log)-1].data, &ep)
	if ep.Code != string(apperr.CodeInternal) {
		t.Fatalf("terminal error payload = %+v", ep)
	}

	// The durable row stays non-terminal until the owner is next used.
	sess, err := env.store.AcquireExisting(context.Background(), chatID)
	if err != nil {
		t.Fatalf("acquire chat: %v", err)
	}
	var durableState string
	err = sess.DB.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT state FROM chat_action WHERE id = ?`, res.Action.ID).Scan(&durableState)
	})
	sess.Release()
	if err != nil {
		t.Fatalf("read durable action: %v", err)
	}
	if durableState != stateRunning {
		t.Fatalf("durable state = %q, want running after failed persist", durableState)
	}

	// The next use of the chat settles the row, so it does not block a new send.
	env.mustSubmit(SubmitRequest{
		Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"again"}`), IdempotencyKey: "persist-fail-2",
	})
	act, err := env.mgr.GetAction(context.Background(), owner, res.Action.ID)
	if err != nil || act.State != stateError || act.Outcome["code"] != "job_lost" {
		t.Fatalf("failed action = %+v err=%v, want job_lost", act, err)
	}
}

func TestTerminalPersistRetriesTransientFailure(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	chatID := env.newChat("persist-retry")
	owner := chatOwner(chatID)

	var calls int32
	env.mgr.terminalWriteHook = func(ctx context.Context, owner Owner, id string, revision int64, state, outcomeJSON string, now int64) (bool, error) {
		if atomic.AddInt32(&calls, 1) == 1 {
			return false, errors.New("transient")
		}
		var matched bool
		err := env.mgr.ownerWrite(ctx, owner, func(tx storage.Tx) error {
			ok, werr := markActionTerminalTx(ctx, tx, owner, id, revision, state, outcomeJSON, now)
			matched = ok
			return werr
		})
		return matched, err
	}
	res := env.mustSubmit(SubmitRequest{
		Owner:          owner,
		Type:           "send",
		Payload:        json.RawMessage(`{"text":"hi"}`),
		IdempotencyKey: "persist-retry-1",
	})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	gate.release(0)
	env.waitFor("action done after retry", func() bool {
		act, err := env.mgr.GetAction(context.Background(), owner, res.Action.ID)
		return err == nil && act.State == stateDone
	})
	if got := atomic.LoadInt32(&calls); got != 2 {
		t.Fatalf("terminal write attempts = %d, want 2", got)
	}
	view, err := env.mgr.GetJob(context.Background(), res.JobID)
	if err != nil || view.State != stateDone {
		t.Fatalf("job view = %+v err=%v, want done", view, err)
	}
}
