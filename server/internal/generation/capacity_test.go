package generation

import (
	"context"
	"testing"
	"time"
)

// TestCallSlotsShareLimits proves a job's calls reuse its own slot, count
// against the shared limits, and wait for other work instead of bypassing it.
func TestCallSlotsShareLimits(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 2
	settings.ConnectionSlots = 2
	settings.Adaptive.Enabled = false
	runner := newGateRunner(false)
	env := newTestEnv(t, envConfig{
		settings: &settings,
		textRun:  runner.run,
		resolver: auxResolver("conn-a"),
	})
	t.Cleanup(runner.releaseAll)
	res := env.mustSubmit(SubmitRequest{
		Owner: chatOwner(env.newChat("slots")), Type: "send",
		Payload: payloadOf(t, map[string]any{"text": "hi"}), IdempotencyKey: "slots-1",
	})
	env.waitFor("job running", func() bool { return runner.count() == 1 })
	j := env.jobPointer(res.JobID)
	m := env.mgr
	ctx := context.Background()
	connA := AdmissionHint{ConnBucket: "conn-a"}
	connB := AdmissionHint{ConnBucket: "conn-b", MaxConcurrency: 1}

	acquire := func(hint AdmissionHint) <-chan func() {
		out := make(chan func(), 1)
		go func() {
			if release, err := m.acquireCallSlot(ctx, j, hint); err == nil {
				out <- release
			}
		}()
		return out
	}
	get := func(ch <-chan func(), what string) func() {
		t.Helper()
		select {
		case release := <-ch:
			return release
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: no slot", what)
			return nil
		}
	}
	blocked := func(ch <-chan func(), what string) {
		t.Helper()
		select {
		case <-ch:
			t.Fatalf("%s: got a slot beyond the limit", what)
		case <-time.After(30 * time.Millisecond):
		}
	}

	own := get(acquire(connA), "own slot")
	extra := get(acquire(connA), "second call")
	third := acquire(connA)
	blocked(third, "third call over api_slots")
	own()
	own = get(third, "third call after a release")
	own()
	extra()

	// Other work holds connection B: the job waits for it, then moves over.
	lease, err := m.admitAuxiliary(connB, settings)
	if err != nil {
		t.Fatalf("admitAuxiliary: %v", err)
	}
	moved := acquire(connB)
	blocked(moved, "call on a busy connection")
	m.releaseAuxiliary(lease)
	get(moved, "call after connection B is free")()

	// A single API slot is the job's own: another connection never deadlocks.
	settings.APISlots = 1
	env.setSettings(settings)
	get(acquire(connA), "other connection with one api slot")()

	// An executor borrows another connection and returns to the job's own.
	done, err := j.handle.CallOn(ctx, connB)
	if err != nil {
		t.Fatalf("CallOn: %v", err)
	}
	m.mu.Lock()
	moved2 := m.runningMetricsLocked()
	m.mu.Unlock()
	if moved2.connCounts["conn-b"] != 1 || moved2.connCounts["conn-a"] != 0 {
		t.Fatalf("occupancy during CallOn = %+v", moved2)
	}
	if err := done(); err != nil {
		t.Fatalf("CallOn done: %v", err)
	}

	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := m.acquireCallSlot(canceled, j, connA); err == nil {
		t.Fatal("acquireCallSlot succeeded on a canceled context")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if rm := m.runningMetricsLocked(); rm.count != 1 || rm.connCounts["conn-a"] != 1 || rm.connCounts["conn-b"] != 0 {
		t.Fatalf("occupancy after the calls = %+v, want only the job", rm)
	}
}

func TestConcurrentCallsFollowsEveryLimit(t *testing.T) {
	a := AdmissionHint{ConnBucket: "a", PoolKey: "pa", MaxConcurrency: 4}
	b := AdmissionHint{ConnBucket: "b", PoolKey: "pb", MaxConcurrency: 1}
	for name, tc := range map[string]struct {
		edit  func(*ProfileSettings)
		hints []AdmissionHint
		want  int
	}{
		"connection cap":        {func(s *ProfileSettings) { s.Adaptive.MinConcurrency = 4 }, []AdmissionHint{b, b, b}, 1},
		"connection slots":      {func(s *ProfileSettings) { s.Adaptive.MinConcurrency = 4; s.ConnectionSlots = 2 }, []AdmissionHint{a, a, a}, 2},
		"api slots":             {func(s *ProfileSettings) { s.Adaptive.MinConcurrency = 4; s.APISlots = 1 }, []AdmissionHint{a, a}, 1},
		"new adaptive pool":     {func(*ProfileSettings) {}, []AdmissionHint{a, a}, 2},
		"only the user's caps":  {func(s *ProfileSettings) { s.APISlots = 0 }, []AdmissionHint{a, a, a, a, a}, 4},
		"adaptive off":          {func(s *ProfileSettings) { s.Adaptive.Enabled = false }, []AdmissionHint{a, a}, 2},
		"different connections": {func(*ProfileSettings) {}, []AdmissionHint{a, b}, 2},
	} {
		t.Run(name, func(t *testing.T) {
			settings := defaultProfileSettings()
			settings.APISlots = 8
			tc.edit(&settings)
			env := newTestEnv(t, envConfig{settings: &settings})
			if got := env.mgr.concurrentCalls(context.Background(), tc.hints); got != tc.want {
				t.Fatalf("concurrentCalls = %d, want %d", got, tc.want)
			}
		})
	}
}
