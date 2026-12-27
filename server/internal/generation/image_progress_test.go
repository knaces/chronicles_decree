package generation

import (
	"encoding/json"
	"testing"
)

func TestImageProgressEvents(t *testing.T) {
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{textRun: gate.run})
	owner := chatOwner(env.newChat("picture"))
	res := env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: json.RawMessage(`{"text":"hi"}`), IdempotencyKey: "p1"})
	env.waitFor("job started", func() bool { return gate.count() == 1 })
	handle := env.jobPointer(res.JobID).handle
	handle.SetImageProgress(0, 2)
	handle.SetImageProgress(0, 0)
	for _, done := range []float64{0.01, 0.31, 0.33, 0.34, 1} {
		handle.SetImageProgress(done, 0)
	}
	want := []StageProgress{{ImagesAhead: 2}, {}, {ImagePercent: 30}, {ImagePercent: 100}}
	got := []StageProgress{}
	for _, event := range env.jobLog(res.JobID) {
		if event.event == "progress" {
			var p StageProgress
			decodeInto(t, event.data, &p)
			got = append(got, p)
		}
	}
	if len(got) != len(want) {
		t.Fatalf("progress = %+v, want %+v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("progress %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}
