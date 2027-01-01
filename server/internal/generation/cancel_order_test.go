package generation

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
)

// A streaming text reply is the action Stop cancels, even with an image queued
// behind it.
func TestCancelStopsRunningTextBeforeQueuedImage(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	owner := chatOwner(env.newChat("order"))

	send := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a"})
	env.waitFor("text running", func() bool { return gate.count() == 1 })
	env.mustSubmit(SubmitRequest{Owner: owner, Type: "image", Payload: json.RawMessage(`{"mode":"raw","prompt":"p"}`), IdempotencyKey: "i"})

	cancel := env.mustSubmit(SubmitRequest{Owner: owner, Type: "cancel", Payload: json.RawMessage(`{}`), IdempotencyKey: "c"})
	if cancel.Action.Outcome["action_id"] != send.Action.ID {
		t.Fatalf("cancel outcome = %+v, want the text action %s", cancel.Action.Outcome, send.Action.ID)
	}
}

// A cancel that names an action stops that one, wherever it is in the queue.
func TestCancelTargetsNamedAction(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	if err := env.mgr.RegisterExecutor(KindImage, funcExecutor(gate.run)); err != nil {
		t.Fatal(err)
	}
	owner := chatOwner(env.newChat("target"))
	other := chatOwner(env.newChat("other"))
	submit := func(owner Owner, typ, payload, key string) Action {
		t.Helper()
		return env.mustSubmit(SubmitRequest{Owner: owner, Type: typ, Payload: json.RawMessage(payload), IdempotencyKey: key}).Action
	}
	state := func(owner Owner, id string) string {
		t.Helper()
		act, err := env.mgr.GetAction(context.Background(), owner, id)
		if err != nil {
			t.Fatal(err)
		}
		return act.State
	}
	cancel := func(id, key string) map[string]any {
		t.Helper()
		return submit(owner, "cancel", `{"action_id":"`+id+`"}`, key).Outcome
	}

	image := submit(owner, "image", `{"mode":"raw","prompt":"p"}`, "i")
	queued := submit(owner, "image", `{"mode":"raw","prompt":"q"}`, "q")
	foreign := submit(other, "send", `{"text":"b"}`, "f")

	if out := cancel(queued.ID, "c1"); out["action_id"] != queued.ID || out["cancelled_queued"] != true {
		t.Fatalf("cancel queued image outcome = %+v", out)
	}
	if got := state(owner, queued.ID); got != stateCancelled {
		t.Fatalf("queued image state = %q, want cancelled", got)
	}
	for key, id := range map[string]string{"c2": queued.ID, "c3": "missing", "c4": foreign.ID} {
		if out := cancel(id, key); out["noop"] != true {
			t.Fatalf("cancel %s outcome = %+v, want noop", id, out)
		}
	}
	if got := state(owner, image.ID); got != stateRunning {
		t.Fatalf("image state = %q, want still running", got)
	}
	if got := state(other, foreign.ID); got != stateRunning {
		t.Fatalf("other chat's action state = %q, want still running", got)
	}
	if out := cancel(image.ID, "c5"); out["cancel_requested"] != true {
		t.Fatalf("cancel running image outcome = %+v", out)
	}
	env.waitFor("image cancelled", func() bool { return state(owner, image.ID) == stateCancelled })

	if err := env.submitErr(SubmitRequest{Owner: owner, Type: "cancel", Payload: json.RawMessage(`{"action_id":" "}`), IdempotencyKey: "c6"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank action_id err = %v, want validation", err)
	}
}

// Reading aloud neither holds up a reply nor takes the Stop meant for it.
func TestSpeechRunsBesideTheReply(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	if err := env.mgr.RegisterExecutor(KindTTS, funcExecutor(gate.run)); err != nil {
		t.Fatal(err)
	}
	owner := chatOwner(env.newChat("aloud"))
	submit := func(typ, payload, key string) SubmitRequest {
		return SubmitRequest{Owner: owner, Type: typ, Payload: json.RawMessage(payload), IdempotencyKey: key}
	}
	speech := env.mustSubmit(submit("speech", `{"row_id":"r1"}`, "s1"))
	reply := env.mustSubmit(submit("send", `{"text":"a"}`, "a"))
	env.waitFor("both running", func() bool { return gate.count() == 2 })

	cancel := env.mustSubmit(submit("cancel", `{}`, "c"))
	if cancel.Action.Outcome["action_id"] != reply.Action.ID {
		t.Fatalf("cancel outcome = %+v, want the reply %s", cancel.Action.Outcome, reply.Action.ID)
	}
	// Stop and send: the cancelled reply does not refuse the next message.
	env.mustSubmit(submit("send", `{"text":"b"}`, "b"))
	act, err := env.mgr.GetAction(context.Background(), owner, speech.Action.ID)
	if err != nil || act.State != stateRunning {
		t.Fatalf("speech = %+v, %v, want still running", act.State, err)
	}
}

// The next message does not wait for a picture, and Stop means the reply. A
// picture asked for during a reply waits for it and belongs to its turn, though
// the message after it starts first.
func TestPictureRunsBesideTheNextMessage(t *testing.T) {
	text, pictures := newGateRunner(false), newGateRunner(false)
	defer text.releaseAll()
	defer pictures.releaseAll()
	env := newTestEnv(t, envConfig{textRun: text.run})
	turns := make(chan any, 2)
	if err := env.mgr.RegisterExecutor(KindImage, funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		turns <- job.Payload()["anchor_turn_id"]
		return pictures.run(ctx, job)
	})); err != nil {
		t.Fatal(err)
	}
	chatID := env.newChat("pictures")
	owner := chatOwner(chatID)
	say := func(text string) string {
		t.Helper()
		row, err := env.chats.AppendRow(context.Background(), chatID, chat.RowInput{Role: "user", Text: text})
		if err != nil {
			t.Fatal(err)
		}
		return row.ID
	}
	submit := func(typ, payload, key string) Action {
		t.Helper()
		return env.mustSubmit(SubmitRequest{Owner: owner, Type: typ, Payload: json.RawMessage(payload), IdempotencyKey: key}).Action
	}

	first := say("one")
	submit("image", `{"mode":"raw","prompt":"p"}`, "i1")
	reply := submit("send", `{"text":"a"}`, "a")
	env.waitFor("both running", func() bool { return text.count() == 1 && pictures.count() == 1 })
	second := say("two")
	submit("image", `{"mode":"raw","prompt":"q"}`, "i2")
	if out := submit("cancel", `{}`, "c").Outcome; out["action_id"] != reply.ID {
		t.Fatalf("cancel outcome = %+v, want the reply %s", out, reply.ID)
	}
	submit("send", `{"text":"b"}`, "b")
	env.waitFor("the next message", func() bool { return text.count() == 2 })
	say("three")
	pictures.releaseAll()
	env.waitFor("the second picture", func() bool { return pictures.count() == 2 })
	if a, b := <-turns, <-turns; a != first || b != second {
		t.Fatalf("turns = %v, %v; want %s, %s", a, b, first, second)
	}
}
