package generation

import (
	"context"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestJobHoldCoversAsyncJobLifetime(t *testing.T) {
	var active atomic.Int64
	gate := make(chan struct{})
	started := make(chan struct{})
	env := newTestEnv(t, envConfig{
		jobHold: func() (func(), bool) {
			active.Add(1)
			var released atomic.Bool
			return func() {
				if released.CompareAndSwap(false, true) {
					active.Add(-1)
				}
			}, true
		},
		textRun: func(ctx context.Context, _ *JobHandle) (map[string]any, error) {
			close(started)
			select {
			case <-gate:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			return map[string]any{"ok": true}, nil
		},
	})
	chatID := env.newChat("hold")
	res := env.mustSubmit(SubmitRequest{
		Owner:          chatOwner(chatID),
		Type:           "send",
		Payload:        json.RawMessage(`{"text":"hi"}`),
		IdempotencyKey: "hold-1",
	})
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("job did not start")
	}
	if got := active.Load(); got != 1 {
		t.Fatalf("active job pins while running = %d, want 1", got)
	}
	close(gate)
	env.waitFor("job terminal", func() bool {
		view, err := env.mgr.GetJob(context.Background(), res.JobID)
		return err == nil && view.State == stateDone
	})
	// The state is stored before the hold is released.
	env.waitFor("job pin released", func() bool { return active.Load() == 0 })

	// A closing owner refuses to start a job (hold ok=false).
	env2 := newTestEnv(t, envConfig{
		jobHold: func() (func(), bool) { return nil, false },
		textRun: func(ctx context.Context, _ *JobHandle) (map[string]any, error) {
			t.Fatal("job ran while owner closing")
			return nil, nil
		},
	})
	chat2 := env2.newChat("hold-closed")
	env2.mustSubmit(SubmitRequest{
		Owner:          chatOwner(chat2),
		Type:           "send",
		Payload:        json.RawMessage(`{"text":"hi"}`),
		IdempotencyKey: "hold-2",
	})
	// The action stays queued; no job was created.
	active2 := env2.mgr.ActiveJobsForOwner(chatOwner(chat2))
	if len(active2) != 0 {
		t.Fatalf("job started with closing hold: %+v", active2)
	}
	list, err := env2.mgr.ListActiveActions(context.Background(), chatOwner(chat2))
	if err != nil {
		t.Fatalf("ListActiveActions: %v", err)
	}
	if len(list) != 1 || list[0].State != stateQueued {
		t.Fatalf("action state with closing hold = %+v", list)
	}
	if !apperr.Is(apperr.Busy("x"), apperr.CodeBusy) {
		t.Fatal("sanity")
	}
}
