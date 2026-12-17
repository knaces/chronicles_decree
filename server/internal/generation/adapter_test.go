package generation

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
)

func TestActionQueueAdapter(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	chatID := env.newChat("adapter")
	owner := chatOwner(chatID)

	waitTerminal := func(actionID string) Action {
		t.Helper()
		var out Action
		env.waitFor("action terminal", func() bool {
			act, err := env.mgr.GetAction(ctx, owner, actionID)
			if err != nil || !isTerminalActionState(act.State) {
				return false
			}
			out = act
			return true
		})
		return out
	}

	inv := commands.Invocation{
		Name:    "image",
		Raw:     "image",
		ArgText: "focus a cat",
		Args:    []string{"focus", "a", "cat"},
		Meta:    commands.RequestMeta{ChatID: chatID, Context: commands.ContextComposer},
	}
	res, err := env.mgr.SubmitAction(ctx, "image", inv)
	if err != nil {
		t.Fatalf("SubmitAction image: %v", err)
	}
	if res.Kind != commands.ResultJobStart {
		t.Fatalf("result kind = %q", res.Kind)
	}
	if res.Message == "" {
		t.Fatal("result message is empty")
	}
	actionID, _ := res.Data["action_id"].(string)
	jobID, _ := res.Data["job_id"].(string)
	if actionID == "" || jobID == "" || res.Data["type"] != "image" {
		t.Fatalf("image result data = %+v", res.Data)
	}
	if state, _ := res.Data["state"].(string); state != stateRunning {
		t.Fatalf("image result state = %q, want running", state)
	}
	act := waitTerminal(actionID)
	if act.Type != "image" || act.Payload["mode"] != "focus" || act.Payload["prompt"] != "a cat" {
		t.Fatalf("stored image action = %+v payload=%+v", act, act.Payload)
	}
	key1 := act.IdempotencyKey
	if !strings.HasPrefix(key1, "cmd_") || len(key1) > 128 {
		t.Fatalf("command idempotency key = %q", key1)
	}
	if string(act.PayloadJSON) != `{"mode":"focus","prompt":"a cat"}` {
		t.Fatalf("stored image payload json = %s", act.PayloadJSON)
	}

	// Default mode when the first token is not a mode; prompt keeps arg text.
	inv2 := commands.Invocation{
		Name:    "img",
		Raw:     "img",
		ArgText: "a cat on a mat",
		Args:    []string{"a", "cat", "on", "a", "mat"},
		Meta:    commands.RequestMeta{ChatID: chatID, Context: commands.ContextComposer},
	}
	res2, err := env.mgr.SubmitAction(ctx, "image", inv2)
	if err != nil {
		t.Fatalf("SubmitAction image default mode: %v", err)
	}
	id2, _ := res2.Data["action_id"].(string)
	act2 := waitTerminal(id2)
	if act2.Payload["mode"] != "scene" || act2.Payload["prompt"] != "a cat on a mat" {
		t.Fatalf("default image payload = %+v", act2.Payload)
	}
	if act2.IdempotencyKey == key1 {
		t.Fatal("command submissions must use fresh idempotency keys")
	}

	// /party submits the party action payload {}.
	invParty := commands.Invocation{
		Name: "party",
		Raw:  "party",
		Meta: commands.RequestMeta{ChatID: chatID, Context: commands.ContextComposer},
	}
	partyRes, err := env.mgr.SubmitAction(ctx, "party", invParty)
	if err != nil {
		t.Fatalf("SubmitAction party: %v", err)
	}
	if partyRes.Kind != commands.ResultJobStart || partyRes.Data["type"] != "party" {
		t.Fatalf("party result = %+v", partyRes)
	}
	pid, _ := partyRes.Data["action_id"].(string)
	if pid == "" {
		t.Fatalf("party result data = %+v", partyRes.Data)
	}
	partyAct := waitTerminal(pid)
	if partyAct.Type != "party" || len(partyAct.Payload) != 0 {
		t.Fatalf("stored party action = %+v payload=%+v", partyAct, partyAct.Payload)
	}
	if partyAct.IdempotencyKey == key1 || partyAct.IdempotencyKey == act2.IdempotencyKey {
		t.Fatal("party command reused idempotency key")
	}

	// Missing/blank chat id and unknown kind are validation errors.
	if _, err := env.mgr.SubmitAction(ctx, "image", commands.Invocation{Meta: commands.RequestMeta{ChatID: "  "}}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank chat id err = %v", err)
	}
	if _, err := env.mgr.SubmitAction(ctx, "explode", commands.Invocation{Meta: commands.RequestMeta{ChatID: chatID}}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown kind err = %v", err)
	}
}

func TestExecutorRegistrationAndGuidedJob(t *testing.T) {
	env := newTestEnv(t, envConfig{})
	ctx := context.Background()
	guided := Owner{Kind: OwnerGuided}

	if err := env.mgr.RegisterExecutor(KindGuided, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("nil executor err = %v, want validation", err)
	}
	exec := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		job.SetPhase("generating")
		job.SetImageID("entity-1")
		job.EmitArtifact("guided", map[string]any{"kind": "universe", "artifact": map[string]any{"name": "X"}})
		job.Emit("custom_note", map[string]any{"ok": true})
		return map[string]any{"card_id": "c1"}, nil
	})
	if err := env.mgr.RegisterExecutor(KindGuided, exec); err != nil {
		t.Fatalf("RegisterExecutor: %v", err)
	}
	if err := env.mgr.RegisterExecutor(KindGuided, exec); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("duplicate executor err = %v, want validation", err)
	}

	res := env.mustSubmit(SubmitRequest{
		Owner:          guided,
		Type:           "card",
		Payload:        json.RawMessage(`{"kind":"universe","brief":"world","connection_id":"c1"}`),
		IdempotencyKey: "g1",
	})
	if res.Action.State != stateRunning || res.JobID == "" {
		t.Fatalf("guided submit = %+v", res)
	}
	env.waitFor("guided action done", func() bool {
		act, err := env.mgr.GetAction(ctx, guided, res.Action.ID)
		return err == nil && act.State == stateDone
	})
	log := env.jobLog(res.JobID)
	wantNames := []string{"start", "artifact", "custom_note", "job_done"}
	if len(log) != len(wantNames) {
		t.Fatalf("guided log (%d) = %+v", len(log), log)
	}
	for i, want := range wantNames {
		if log[i].event != want || log[i].seq != int64(i+1) {
			t.Fatalf("guided event %d = seq %d %s, want seq %d %s", i, log[i].seq, log[i].event, i+1, want)
		}
	}
	var startP StartPayload
	decodeInto(t, log[0].data, &startP)
	if startP.JobID != res.JobID || startP.ActionID != res.Action.ID || startP.Operation != string(KindGuided) || startP.ChatID != "" {
		t.Fatalf("guided start payload = %+v", startP)
	}
	var artifactP ArtifactPayload
	decodeInto(t, log[1].data, &artifactP)
	if artifactP.Kind != "guided" {
		t.Fatalf("guided artifact payload = %+v", artifactP)
	}
	var done JobDonePayload
	decodeInto(t, log[3].data, &done)
	if done.JobID != res.JobID || done.Outcome["card_id"] != "c1" {
		t.Fatalf("guided job_done = %+v", done)
	}

	view, err := env.mgr.GetJob(ctx, res.JobID)
	if err != nil {
		t.Fatalf("GetJob guided: %v", err)
	}
	if view.State != stateDone || view.Phase != "generating" || view.ImageID != "entity-1" || view.Kind != KindGuided || view.Priority != 1 || view.Owner != guided {
		t.Fatalf("guided job view = %+v", view)
	}
	act, err := env.mgr.GetAction(ctx, guided, res.Action.ID)
	if err != nil || act.State != stateDone || act.Outcome["card_id"] != "c1" {
		t.Fatalf("guided action = %+v err=%v", act, err)
	}

	s, err := env.mgr.OpenActionStream(ctx, guided, res.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream guided: %v", err)
	}
	seq, ev, data := mustRead(t, env, s)
	if ev != "snapshot" || seq != 4 {
		t.Fatalf("guided terminal snapshot seq=%d event=%s", seq, ev)
	}
	var snap SnapshotPayload
	decodeInto(t, data, &snap)
	if snap.State != stateDone || snap.LastSeq != 4 || len(snap.Artifacts) != 1 || snap.Outcome["card_id"] != "c1" {
		t.Fatalf("guided snapshot = %+v", snap)
	}
	seq, ev, data = mustRead(t, env, s)
	if ev != "job_done" || seq != 4 {
		t.Fatalf("guided terminal seq=%d event=%s data=%s", seq, ev, data)
	}
	expectEOF(t, env, s)
	s.Close()
}

func TestReplyStubNotConfigured(t *testing.T) {
	env := newTestEnv(t, envConfig{useStubReply: true})
	ctx := context.Background()
	chatID := env.newChat("stub")
	owner := chatOwner(chatID)
	res := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "stub1"})
	env.waitFor("stub reply error", func() bool {
		act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
		return err == nil && act.State == stateError
	})
	act, err := env.mgr.GetAction(ctx, owner, res.Action.ID)
	if err != nil {
		t.Fatalf("GetAction stub: %v", err)
	}
	if act.Outcome["code"] != string(apperr.CodeNotConfigured) {
		t.Fatalf("stub outcome = %+v", act.Outcome)
	}
	msg, _ := act.Outcome["error"].(string)
	if !strings.Contains(msg, "reply pipeline is not configured") {
		t.Fatalf("stub outcome error = %q", msg)
	}
	view, err := env.mgr.GetJob(ctx, res.JobID)
	if err != nil {
		t.Fatalf("GetJob stub: %v", err)
	}
	if view.State != stateError || view.Code != string(apperr.CodeNotConfigured) || !strings.Contains(view.Error, "reply pipeline is not configured") {
		t.Fatalf("stub job view = %+v", view)
	}
	// Minimal action stream logs only the terminal error at seq 1.
	s, err := env.mgr.OpenActionStream(ctx, owner, res.Action.ID, 0)
	if err != nil {
		t.Fatalf("OpenActionStream stub: %v", err)
	}
	seq, ev, data := mustRead(t, env, s)
	if ev != "snapshot" || seq != 1 {
		t.Fatalf("stub snapshot seq=%d event=%s", seq, ev)
	}
	var snap SnapshotPayload
	decodeInto(t, data, &snap)
	if snap.State != stateError || snap.Code != string(apperr.CodeNotConfigured) {
		t.Fatalf("stub snapshot payload = %+v", snap)
	}
	seq, ev, data = mustRead(t, env, s)
	if ev != "error" || seq != 1 {
		t.Fatalf("stub terminal seq=%d event=%s data=%s", seq, ev, data)
	}
	var ep ErrorPayload
	decodeInto(t, data, &ep)
	if ep.Code != string(apperr.CodeNotConfigured) || !strings.Contains(ep.Error, "reply pipeline is not configured") {
		t.Fatalf("stub error payload = %+v", ep)
	}
	expectEOF(t, env, s)
	s.Close()
}
