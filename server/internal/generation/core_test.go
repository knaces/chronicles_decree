package generation

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/storage"
)

func TestCanonicalAndHash(t *testing.T) {
	canon, err := canonicalJSONMap(map[string]any{
		"b": json.Number("1e3"),
		"a": json.Number("1.5"),
		"z": []any{json.Number("1.0"), "x"},
	})
	if err != nil {
		t.Fatalf("canonicalJSONMap: %v", err)
	}
	if string(canon) != `{"a":1.5,"b":1000,"z":[1,"x"]}` {
		t.Fatalf("canonical map = %s", canon)
	}

	c1, _, err := canonicalizePayload(json.RawMessage(`{"width":1e3,"prompt":"a cat","mode":"scene"}`))
	if err != nil {
		t.Fatalf("canonicalize payload 1: %v", err)
	}
	c2, _, err := canonicalizePayload(json.RawMessage(`{"mode":"scene","prompt":"a cat","width":1000.0}`))
	if err != nil {
		t.Fatalf("canonicalize payload 2: %v", err)
	}
	if string(c1) != string(c2) {
		t.Fatalf("canonical payload mismatch: %s vs %s", c1, c2)
	}
	if string(c1) != `{"mode":"scene","prompt":"a cat","width":1000}` {
		t.Fatalf("canonical payload = %s", c1)
	}
	owner := chatOwner("chat1")
	if bodyHash(owner, "image", c1) != bodyHash(owner, "image", c2) {
		t.Fatal("body hash mismatch for canonical-equal payloads")
	}
	if bodyHash(owner, "image", c1) == bodyHash(Owner{Kind: OwnerGuided}, "image", c1) {
		t.Fatal("body hash must include owner")
	}
	if bodyHash(owner, "image", c1) == bodyHash(owner, "send", c1) {
		t.Fatal("body hash must include type")
	}

	for _, raw := range []string{"", "null", "[]", `"x"`, "123", `{"a":1} trailing`, "{"} {
		if _, _, err := canonicalizePayload(json.RawMessage(raw)); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("canonicalizePayload(%q) err = %v, want validation", raw, err)
		}
	}
	if err := validateIdempotencyKey(""); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty key err = %v", err)
	}
	if err := validateIdempotencyKey(strings.Repeat("a", 129)); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("long key err = %v", err)
	}
}

func TestSubmitValidation(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	chatID := env.newChat("v")
	owner := chatOwner(chatID)

	cases := []struct {
		name string
		req  SubmitRequest
	}{
		{"missing key", SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`)}},
		{"long key", SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: strings.Repeat("k", 129)}},
		{"missing payload", SubmitRequest{Owner: owner, Type: "send", IdempotencyKey: "k1"}},
		{"null payload", SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`null`), IdempotencyKey: "k2"}},
		{"array payload", SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`[]`), IdempotencyKey: "k3"}},
		{"unknown type", SubmitRequest{Owner: owner, Type: "explode", Payload: json.RawMessage(`{}`), IdempotencyKey: "k4"}},
		{"empty send text", SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"  "}`), IdempotencyKey: "k5"}},
		{"unknown send field", SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi","extra":1}`), IdempotencyKey: "k6"}},
		{"bad owner kind", SubmitRequest{Owner: Owner{Kind: "bogus", ID: "x"}, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "k7"}},
		{"guided owner with id", SubmitRequest{Owner: Owner{Kind: OwnerGuided, ID: "x"}, Type: "card", Payload: json.RawMessage(`{"kind":"universe","brief":"b"}`), IdempotencyKey: "k8"}},
		{"empty chat id", SubmitRequest{Owner: chatOwner(""), Type: "continue", Payload: json.RawMessage(`{}`), IdempotencyKey: "k9"}},
		{"unknown guided type", SubmitRequest{Owner: Owner{Kind: OwnerGuided}, Type: "bogus", Payload: json.RawMessage(`{}`), IdempotencyKey: "k10"}},
		{"guided card array payload", SubmitRequest{Owner: Owner{Kind: OwnerGuided}, Type: "card", Payload: json.RawMessage(`[]`), IdempotencyKey: "k11"}},
		{"negative image width", SubmitRequest{Owner: owner, Type: "image", Payload: json.RawMessage(`{"width":-1}`), IdempotencyKey: "k12"}},
		{"bad image mode", SubmitRequest{Owner: owner, Type: "image", Payload: json.RawMessage(`{"mode":"zoom"}`), IdempotencyKey: "k13"}},
		{"unknown continue field", SubmitRequest{Owner: owner, Type: "continue", Payload: json.RawMessage(`{"x":1}`), IdempotencyKey: "k14"}},
	}
	for _, tc := range cases {
		if err := env.submitErr(tc.req); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s: err = %v, want validation", tc.name, err)
		}
	}

	// Missing chat owner maps to not_found from the chat store.
	if err := env.submitErr(SubmitRequest{Owner: chatOwner("missing-chat"), Type: "continue", Payload: json.RawMessage(`{}`), IdempotencyKey: "k20"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing chat err = %v, want not_found", err)
	}

	// OwnerExists hook is consulted before record creation.
	env2 := newTestEnv(t, envConfig{ownerExists: func(ctx context.Context, o Owner) error {
		return apperr.NotFound("owner not found")
	}})
	if err := env2.submitErr(SubmitRequest{Owner: Owner{Kind: OwnerCharacter, ID: "nobody"}, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "k1"}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("OwnerExists err = %v, want not_found", err)
	}
}

func TestIdempotencyReplayAndConflict(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 10
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
	chatID := env.newChat("idem")
	owner := chatOwner(chatID)

	r1 := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hello"}`), IdempotencyKey: "k1"})
	if r1.Replay {
		t.Fatal("first submit must not be replay")
	}
	if r1.Action.State != stateRunning || r1.JobID == "" || !strings.HasPrefix(r1.JobID, "job_") {
		t.Fatalf("first submit result = %+v", r1)
	}
	if r1.Action.Seq != 1 || r1.Action.Revision != 2 {
		t.Fatalf("action seq/rev = %d/%d, want 1/2", r1.Action.Seq, r1.Action.Revision)
	}

	// Same key and canonical-equivalent body replays the same action.
	r2 := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{ "text" : "hello" }`), IdempotencyKey: "k1"})
	if !r2.Replay || r2.Action.ID != r1.Action.ID || r2.JobID != r1.JobID {
		t.Fatalf("replay result = %+v, want same action %s", r2, r1.Action.ID)
	}
	if r2.Action.State != stateRunning || r2.Action.JobID != r1.JobID {
		t.Fatalf("replay action = %+v", r2.Action)
	}

	// Same key, different body/type -> idempotency_conflict naming existing.
	err := env.submitErr(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"other"}`), IdempotencyKey: "k1"})
	if !apperr.Is(err, apperr.CodeIdempotencyConflict) {
		t.Fatalf("conflict err = %v", err)
	}
	if ae, _ := apperr.From(err); ae.Details["action_id"] != r1.Action.ID {
		t.Fatalf("conflict details = %+v", ae.Details)
	}
	err = env.submitErr(SubmitRequest{Owner: owner, Type: "continue", Payload: json.RawMessage(`{}`), IdempotencyKey: "k1"})
	if !apperr.Is(err, apperr.CodeIdempotencyConflict) {
		t.Fatalf("type conflict err = %v", err)
	}

	// Same key on a different owner creates a separate action.
	chat2 := env.newChat("idem2")
	r3 := env.mustSubmit(SubmitRequest{Owner: chatOwner(chat2), Type: "send", Payload: json.RawMessage(`{"text":"hello"}`), IdempotencyKey: "k1"})
	if r3.Replay || r3.Action.ID == r1.Action.ID || r3.Action.Seq != 1 {
		t.Fatalf("other owner result = %+v", r3)
	}

	// Canonical numbers/keys: image payloads with key-order and numeric-form
	// differences share the body hash.
	chat3 := env.newChat("idem3")
	owner3 := chatOwner(chat3)
	img1 := env.mustSubmit(SubmitRequest{Owner: owner3, Type: "image", Payload: json.RawMessage(`{"mode":"scene","prompt":"a cat","width":1e3}`), IdempotencyKey: "img-key"})
	img2 := env.mustSubmit(SubmitRequest{Owner: owner3, Type: "image", Payload: json.RawMessage(`{"width":1000.0,"prompt":"a cat","mode":"scene"}`), IdempotencyKey: "img-key"})
	if !img2.Replay || img2.Action.ID != img1.Action.ID {
		t.Fatalf("canonical replay mismatch: %+v vs %+v", img2.Action, img1.Action)
	}
	if string(img1.Action.PayloadJSON) != `{"mode":"scene","prompt":"a cat","width":1000}` {
		t.Fatalf("stored canonical payload = %s", img1.Action.PayloadJSON)
	}
	env.waitFor("image action terminal error", func() bool {
		act, err := env.mgr.GetAction(context.Background(), owner3, img1.Action.ID)
		return err == nil && isTerminalActionState(act.State)
	})
	img3 := env.mustSubmit(SubmitRequest{Owner: owner3, Type: "image", Payload: json.RawMessage(`{"mode":"scene","prompt":"a cat","width":1e3}`), IdempotencyKey: "img-key"})
	if !img3.Replay || img3.Action.ID != img1.Action.ID {
		t.Fatalf("terminal replay mismatch: %+v", img3)
	}
}

func TestIdempotencyExpiryPrunes(t *testing.T) {
	env := newTestEnv(t, envConfig{retention: time.Hour})
	chatID := env.newChat("expiry")
	owner := chatOwner(chatID)
	ctx := context.Background()

	c1 := env.mustSubmit(SubmitRequest{Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "cancel-1"})
	if c1.Action.Outcome["noop"] != true {
		t.Fatalf("cancel outcome = %+v", c1.Action.Outcome)
	}
	env.clock.Advance(2 * time.Hour)
	c2 := env.mustSubmit(SubmitRequest{Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "cancel-1"})
	if c2.Replay || c2.Action.ID == c1.Action.ID {
		t.Fatalf("expired cancel replay = %+v, want new action", c2)
	}
	if _, err := env.mgr.GetAction(ctx, owner, c1.Action.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("old pruned action err = %v, want not_found", err)
	}
}

func TestQueueLimits(t *testing.T) {
	t.Run("max_chat_jobs", func(t *testing.T) {
		settings := defaultProfileSettings()
		settings.MaxChatJobs = 1
		settings.MaxGlobalJobs = 10
		gate := newGateRunner(false)
		defer gate.releaseAll()
		env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
		chatID := env.newChat("limit")
		owner := chatOwner(chatID)
		env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "k1"})
		err := env.submitErr(SubmitRequest{Owner: owner, Type: "image", Payload: json.RawMessage(`{"anchor_turn_id":"t1"}`), IdempotencyKey: "k2"})
		if !apperr.Is(err, apperr.CodeQueueFull) {
			t.Fatalf("err = %v, want queue_full", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["limit"] != 1 || ae.Details["retry_after"] == nil {
			t.Fatalf("queue_full details = %+v", ae.Details)
		}
	})

	t.Run("max_global_jobs", func(t *testing.T) {
		settings := defaultProfileSettings()
		settings.MaxGlobalJobs = 1
		gate := newGateRunner(false)
		defer gate.releaseAll()
		env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
		chatA := env.newChat("ga")
		chatB := env.newChat("gb")
		env.mustSubmit(SubmitRequest{Owner: chatOwner(chatA), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "k1"})
		err := env.submitErr(SubmitRequest{Owner: chatOwner(chatB), Type: "send", Payload: json.RawMessage(`{"text":"b"}`), IdempotencyKey: "k2"})
		if !apperr.Is(err, apperr.CodeQueueFull) {
			t.Fatalf("err = %v, want queue_full", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["limit"] != 1 {
			t.Fatalf("queue_full details = %+v", ae.Details)
		}
	})

	t.Run("profile active counts globally", func(t *testing.T) {
		settings := defaultProfileSettings()
		settings.MaxGlobalJobs = 1
		block := make(chan struct{})
		defer close(block)
		env := newTestEnv(t, envConfig{settings: &settings})
		if err := env.mgr.RegisterExecutor(KindGuided, funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
			select {
			case <-block:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			return map[string]any{"ok": true}, nil
		})); err != nil {
			t.Fatalf("register executor: %v", err)
		}
		guided := Owner{Kind: OwnerGuided}
		env.mustSubmit(SubmitRequest{Owner: guided, Type: "card", Payload: json.RawMessage(`{"kind":"universe","brief":"b"}`), IdempotencyKey: "g1"})
		chatID := env.newChat("gchat")
		err := env.submitErr(SubmitRequest{Owner: chatOwner(chatID), Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "c1"})
		if !apperr.Is(err, apperr.CodeQueueFull) {
			t.Fatalf("err = %v, want queue_full", err)
		}
	})
}

func TestTextGuardStopAndSend(t *testing.T) {
	gate := newGateRunner(true)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	chatID := env.newChat("stopsend")
	owner := chatOwner(chatID)
	ctx := context.Background()

	first := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"first"}`), IdempotencyKey: "k1"})
	if first.Action.State != stateRunning || first.JobID == "" {
		t.Fatalf("first = %+v", first)
	}
	env.waitFor("first job started", func() bool { return gate.count() == 1 })

	// A second text action conflicts with details naming the live action/job.
	err := env.submitErr(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"second"}`), IdempotencyKey: "k2"})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("second send err = %v, want conflict", err)
	}
	ae, _ := apperr.From(err)
	if ae.Details["action_id"] != first.Action.ID || ae.Details["job_id"] != first.JobID || ae.Details["kind"] != "send" {
		t.Fatalf("conflict details = %+v", ae.Details)
	}
	active, err := env.mgr.ListActiveActions(ctx, owner)
	if err != nil || len(active) != 1 {
		t.Fatalf("active actions = %+v err=%v, want 1", active, err)
	}

	// Cancel accepts the running head.
	cancelRes := env.mustSubmit(SubmitRequest{Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "c1"})
	if cancelRes.Action.Type != "cancel" || cancelRes.Action.State != stateDone || cancelRes.Action.JobID != "" {
		t.Fatalf("cancel action = %+v", cancelRes.Action)
	}
	if cancelRes.Action.Outcome["action_id"] != first.Action.ID || cancelRes.Action.Outcome["job_id"] != first.JobID || cancelRes.Action.Outcome["cancel_requested"] != true {
		t.Fatalf("cancel outcome = %+v", cancelRes.Action.Outcome)
	}
	env.mgr.mu.Lock()
	applied := env.mgr.cancelApplied[first.Action.ID]
	env.mgr.mu.Unlock()
	if !applied {
		t.Fatal("cancelApplied not set for running head")
	}

	// Stop & Send: one successor may queue while the active action settles.
	succ := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"successor"}`), IdempotencyKey: "k3"})
	if succ.Action.State != stateQueued || succ.Action.JobID != "" {
		t.Fatalf("successor = %+v, want queued without job", succ)
	}
	if gate.count() != 1 {
		t.Fatalf("successor started before first settled: calls=%d", gate.count())
	}

	// Replaying the cancel key must not re-apply or disturb the successor.
	replayCancel := env.mustSubmit(SubmitRequest{Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "c1"})
	if !replayCancel.Replay || replayCancel.Action.ID != cancelRes.Action.ID {
		t.Fatalf("cancel replay = %+v", replayCancel)
	}
	env.mgr.mu.Lock()
	_, succStarted := env.mgr.jobsByAction[succ.Action.ID]
	env.mgr.mu.Unlock()
	if succStarted {
		t.Fatal("replayed cancel must not start/cancel successor")
	}

	// A second queued text successor conflicts naming the queued successor.
	err = env.submitErr(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"third"}`), IdempotencyKey: "k4"})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("third send err = %v, want conflict", err)
	}
	ae, _ = apperr.From(err)
	if ae.Details["action_id"] != succ.Action.ID || ae.Details["job_id"] != "" || ae.Details["kind"] != "send" {
		t.Fatalf("queued conflict details = %+v", ae.Details)
	}

	// Releasing the first job settles it cancelled and starts the successor.
	gate.release(0)
	env.waitFor("successor started", func() bool { return gate.count() == 2 })
	firstAct, err := env.mgr.GetAction(ctx, owner, first.Action.ID)
	if err != nil {
		t.Fatalf("GetAction first: %v", err)
	}
	if firstAct.State != stateCancelled || firstAct.TerminalAt == 0 {
		t.Fatalf("first action after release = %+v, want cancelled", firstAct)
	}
	// Terminal replay of first action: snapshot then cancelled.
	s, err := env.mgr.OpenActionStream(ctx, owner, first.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream first: %v", err)
	}
	seq, ev, data := mustRead(t, env, s)
	if ev != "snapshot" {
		t.Fatalf("unexpected first event seq=%d event=%s data=%s", seq, ev, data)
	}
	seq, ev, data = mustRead(t, env, s)
	if ev != "cancelled" {
		t.Fatalf("first terminal event = %s, want cancelled", ev)
	}
	var cp CancelledPayload
	decodeInto(t, data, &cp)
	if cp.JobID != first.JobID {
		t.Fatalf("cancelled payload = %+v", cp)
	}
	expectEOF(t, env, s)
	s.Close()

	// Successor job is running; release it to finish done.
	succJobID := succ.JobID
	active, err = env.mgr.ListActiveActions(ctx, owner)
	if err != nil || len(active) != 1 || active[0].ID != succ.Action.ID || active[0].JobID == "" || active[0].State != stateRunning {
		t.Fatalf("active after successor start = %+v err=%v", active, err)
	}
	succJobID = active[0].JobID
	gate.release(1)
	env.waitFor("successor done", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, succ.Action.ID)
		return err == nil && act.State == stateDone
	})
	view, err := env.mgr.GetJob(ctx, succJobID)
	if err != nil || view.State != stateDone {
		t.Fatalf("successor job view = %+v err=%v", view, err)
	}
	active, _ = env.mgr.ListActiveActions(ctx, owner)
	if len(active) != 0 {
		t.Fatalf("active actions after completion = %+v", active)
	}
}

func TestCancelNoopAndQueuedCancel(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 1
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
	ctx := context.Background()

	// No live action -> noop cancel.
	chatA := env.newChat("cancelA")
	ownerA := chatOwner(chatA)
	noop := env.mustSubmit(SubmitRequest{Owner: ownerA, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "noop"})
	if noop.Action.State != stateDone || noop.Action.Outcome["noop"] != true {
		t.Fatalf("noop cancel = %+v", noop.Action)
	}
	s, err := env.mgr.OpenActionStream(ctx, ownerA, noop.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream noop: %v", err)
	}
	seq, ev, data := mustRead(t, env, s)
	if ev != "snapshot" || seq != 1 {
		t.Fatalf("noop snapshot seq=%d event=%s", seq, ev)
	}
	seq, ev, data = mustRead(t, env, s)
	if ev != "job_done" || seq != 1 {
		t.Fatalf("noop terminal seq=%d event=%s", seq, ev)
	}
	var done JobDonePayload
	decodeInto(t, data, &done)
	if done.Outcome["noop"] != true {
		t.Fatalf("noop job_done payload = %+v", done)
	}
	expectEOF(t, env, s)
	s.Close()

	// Running chat A occupies the single API slot.
	runA := env.mustSubmit(SubmitRequest{Owner: ownerA, Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a1"})
	env.waitFor("chat A running", func() bool { return gate.count() == 1 })

	// Chat B's text action is queued (head, no job yet).
	chatB := env.newChat("cancelB")
	ownerB := chatOwner(chatB)
	queuedB := env.mustSubmit(SubmitRequest{Owner: ownerB, Type: "send", Payload: json.RawMessage(`{"text":"b"}`), IdempotencyKey: "b1"})
	if queuedB.Action.State != stateQueued || queuedB.JobID != "" {
		t.Fatalf("chat B action = %+v, want queued", queuedB)
	}

	// Cancel on chat B terminalizes the queued action without side effects.
	cancelB := env.mustSubmit(SubmitRequest{Owner: ownerB, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "b-cancel"})
	if cancelB.Action.Outcome["action_id"] != queuedB.Action.ID || cancelB.Action.Outcome["cancelled_queued"] != true {
		t.Fatalf("queued cancel outcome = %+v", cancelB.Action.Outcome)
	}
	actB, err := env.mgr.GetAction(ctx, ownerB, queuedB.Action.ID)
	if err != nil {
		t.Fatalf("GetAction queued B: %v", err)
	}
	if actB.State != stateCancelled || actB.JobID != "" || actB.TerminalAt == 0 {
		t.Fatalf("cancelled queued action = %+v", actB)
	}
	activeB, _ := env.mgr.ListActiveActions(ctx, ownerB)
	if len(activeB) != 0 {
		t.Fatalf("chat B active after queued cancel = %+v", activeB)
	}
	if _, err := env.mgr.GetJob(ctx, "job_none"); !apperr.Is(err, apperr.CodeJobLost) {
		t.Fatalf("missing job err = %v, want job_lost", err)
	}

	// Minimal terminal log: snapshot then cancelled at seq 1.
	s2, err := env.mgr.OpenActionStream(ctx, ownerB, queuedB.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream queued B: %v", err)
	}
	seq, ev, data = mustRead(t, env, s2)
	if ev != "snapshot" || seq != 1 {
		t.Fatalf("queued cancel snapshot seq=%d event=%s", seq, ev)
	}
	var snap SnapshotPayload
	decodeInto(t, data, &snap)
	if snap.State != stateCancelled || snap.LastSeq != 1 {
		t.Fatalf("queued cancel snapshot = %+v", snap)
	}
	seq, ev, data = mustRead(t, env, s2)
	if ev != "cancelled" || seq != 1 {
		t.Fatalf("queued cancel terminal seq=%d event=%s", seq, ev)
	}
	var cancelled CancelledPayload
	decodeInto(t, data, &cancelled)
	if cancelled.JobID != "" {
		t.Fatalf("queued cancel payload = %+v", cancelled)
	}
	expectEOF(t, env, s2)
	s2.Close()

	// Cancel again -> noop.
	cancelNoop := env.mustSubmit(SubmitRequest{Owner: ownerB, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "b-cancel2"})
	if cancelNoop.Action.Outcome["noop"] != true {
		t.Fatalf("second cancel outcome = %+v", cancelNoop.Action.Outcome)
	}

	// No chat rows were written.
	st, err := env.chats.State(ctx, chatB, 20)
	if err != nil || len(st.Rows) != 0 {
		t.Fatalf("chat B rows = %+v err=%v", st.Rows, err)
	}
	gate.release(0)
	env.waitFor("chat A done", func() bool {
		act, err := env.mgr.GetAction(ctx, ownerA, runA.Action.ID)
		return err == nil && act.State == stateDone
	})
}

func TestRestartJobLost(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	chatID := env.newChat("restart")
	owner := chatOwner(chatID)
	now := env.clock.Now().UnixMilli()

	sess, err := env.store.AcquireExisting(ctx, chatID)
	if err != nil {
		t.Fatalf("acquire chat: %v", err)
	}
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO chat_action (id, idempotency_key, body_hash, type, payload_json, state, seq, job_id, outcome_json, created_at, updated_at, terminal_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			"act_stale_chat", "stale-key", "hash", "send", `{"text":"hi"}`, "running", 1, "job_stale_chat", "{}", now, now, 0, 1)
		return err
	})
	sess.Release()
	if err != nil {
		t.Fatalf("insert stale chat action: %v", err)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO owner_action (id, owner_kind, owner_id, idempotency_key, body_hash, type, payload_json, state, seq, job_id, outcome_json, created_at, updated_at, terminal_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			"act_stale_guided", "guided", "", "g-key", "hash", "card", `{"kind":"universe","brief":"make"}`, "running", 1, "job_stale_guided", "{}", now, now, 0, 1)
		return err
	}); err != nil {
		t.Fatalf("insert stale guided action: %v", err)
	}

	if err := env.mgr.Close(); err != nil {
		t.Fatalf("close old manager: %v", err)
	}
	env.mgr = env.buildManager()

	// Chat reconciliation happens on space open: the durable chat_action row is
	// terminal error job_lost on disk immediately, before any owner access.
	readState := func() (state, outcome string, revision int64, terminalAt int64) {
		t.Helper()
		sess, serr := env.store.AcquireExisting(ctx, chatID)
		if serr != nil {
			t.Fatalf("acquire chat: %v", serr)
		}
		defer sess.Release()
		werr := sess.DB.Read(ctx, func(tx storage.Tx) error {
			return tx.QueryRow(ctx,
				`SELECT state, outcome_json, revision, terminal_at FROM chat_action WHERE id = ?`, "act_stale_chat",
			).Scan(&state, &outcome, &revision, &terminalAt)
		})
		if werr != nil {
			t.Fatalf("read stale chat action: %v", werr)
		}
		return
	}
	state, outcome, revision, terminalAt := readState()
	if state != stateError || !strings.Contains(outcome, `"job_lost"`) || revision != 2 || terminalAt == 0 {
		t.Fatalf("on-disk stale chat action = state %q outcome %s rev %d terminal %d, want terminal job_lost rev2",
			state, outcome, revision, terminalAt)
	}

	active, err := env.mgr.ListActiveActions(ctx, owner)
	if err != nil {
		t.Fatalf("ListActiveActions: %v", err)
	}
	if len(active) != 0 {
		t.Fatalf("stale actions still active: %+v", active)
	}
	act, err := env.mgr.GetAction(ctx, owner, "act_stale_chat")
	if err != nil {
		t.Fatalf("GetAction stale chat: %v", err)
	}
	if act.State != stateError || act.Outcome["code"] != "job_lost" || act.TerminalAt == 0 || act.Revision != 2 {
		t.Fatalf("stale chat action = %+v", act)
	}
	if _, err := env.mgr.GetJob(ctx, "job_stale_chat"); !apperr.Is(err, apperr.CodeJobLost) {
		t.Fatalf("stale job err = %v, want job_lost", err)
	}
	if _, err := env.mgr.OpenJobStream(ctx, "job_stale_chat", 0); !apperr.Is(err, apperr.CodeJobLost) {
		t.Fatalf("OpenJobStream stale err = %v, want job_lost", err)
	}
	s, err := env.mgr.OpenActionStream(ctx, owner, "act_stale_chat", 0)
	if err != nil {
		t.Fatalf("OpenActionStream stale chat: %v", err)
	}
	seq, ev, data := mustRead(t, env, s)
	if ev != "snapshot" || seq != 1 {
		t.Fatalf("stale snapshot seq=%d event=%s", seq, ev)
	}
	var snap SnapshotPayload
	decodeInto(t, data, &snap)
	if snap.State != stateError || snap.Code != "job_lost" || snap.LastSeq != 1 {
		t.Fatalf("stale snapshot = %+v", snap)
	}
	seq, ev, data = mustRead(t, env, s)
	if ev != "error" || seq != 1 {
		t.Fatalf("stale terminal event = %s seq=%d", ev, seq)
	}
	var ep ErrorPayload
	decodeInto(t, data, &ep)
	if ep.Code != "job_lost" {
		t.Fatalf("stale error payload = %+v", ep)
	}
	expectEOF(t, env, s)
	s.Close()

	// Profile rows are recovered at New (no owner access needed first).
	guided := Owner{Kind: OwnerGuided}
	gActive, err := env.mgr.ListActiveActions(ctx, guided)
	if err != nil || len(gActive) != 0 {
		t.Fatalf("guided active = %+v err=%v", gActive, err)
	}
	gAct, err := env.mgr.GetAction(ctx, guided, "act_stale_guided")
	if err != nil {
		t.Fatalf("GetAction stale guided: %v", err)
	}
	if gAct.State != stateError || gAct.Outcome["code"] != "job_lost" {
		t.Fatalf("stale guided action = %+v", gAct)
	}
	if _, err := env.mgr.GetJob(ctx, "job_stale_guided"); !apperr.Is(err, apperr.CodeJobLost) {
		t.Fatalf("stale guided job err = %v", err)
	}
	gs, err := env.mgr.OpenActionStream(ctx, guided, "act_stale_guided", 0)
	if err != nil {
		t.Fatalf("OpenActionStream stale guided: %v", err)
	}
	if _, ev, _ := mustRead(t, env, gs); ev != "snapshot" {
		t.Fatalf("guided stale first event = %s", ev)
	}
	if _, ev, data := mustRead(t, env, gs); ev != "error" {
		t.Fatalf("guided stale terminal = %s data=%s", ev, data)
	}
	expectEOF(t, env, gs)
	gs.Close()

	// New actions after restart continue the durable seq.
	next := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"after"}`), IdempotencyKey: "new-key"})
	if next.Action.Seq != 2 {
		t.Fatalf("post-restart seq = %d, want 2", next.Action.Seq)
	}
}

func TestPartyDisabledValidation(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	if err := env.chats.RegisterSettingKeys(party.SettingKeys()...); err != nil {
		t.Fatalf("register party keys: %v", err)
	}
	chatID := env.newChat("party")
	owner := chatOwner(chatID)
	settings, err := env.chats.GetSettings(ctx, chatID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if _, err := env.chats.PatchSettings(ctx, chatID, settings.Revision, map[string]any{"party.enabled": false}, nil); err != nil {
		t.Fatalf("PatchSettings: %v", err)
	}
	err = env.submitErr(SubmitRequest{Owner: owner, Type: "party", Payload: json.RawMessage(`{}`), IdempotencyKey: "p1"})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("party disabled err = %v, want validation", err)
	}
	active, _ := env.mgr.ListActiveActions(ctx, owner)
	if len(active) != 0 {
		t.Fatalf("party disabled created action: %+v", active)
	}
}
