package generation

import (
	"encoding/json"
	"testing"
)

// Owner actions run one at a time in submission order, so a streaming text
// reply is always the action Stop cancels, even with an image queued behind it.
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
