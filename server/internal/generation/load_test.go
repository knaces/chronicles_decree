package generation

import (
	"context"
	"encoding/json"
	"testing"
)

// StopAll ends running work and drops what waits, also of other chats.
func TestStopAll(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 1
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
	ctx := context.Background()
	for _, name := range []string{"one", "two", "three"} {
		if _, err := env.mgr.Submit(ctx, SubmitRequest{Owner: chatOwner(env.newChat(name)), Type: "send",
			Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: name}); err != nil {
			t.Fatal(err)
		}
	}
	if got := env.mgr.Load(); got != (Load{Running: 1, Waiting: 2}) {
		t.Fatalf("load = %+v", got)
	}
	if err := env.mgr.StopAll(ctx); err != nil {
		t.Fatal(err)
	}
	env.waitFor("nothing left", func() bool { return env.mgr.Load() == Load{} })
}
