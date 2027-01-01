package generation

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/internal/provider"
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
		"connection cap":       {func(s *ProfileSettings) { s.Adaptive.MinConcurrency = 4 }, []AdmissionHint{b, b, b}, 1},
		"connection slots":     {func(s *ProfileSettings) { s.Adaptive.MinConcurrency = 4; s.ConnectionSlots = 2 }, []AdmissionHint{a, a, a}, 2},
		"api slots":            {func(s *ProfileSettings) { s.Adaptive.MinConcurrency = 4; s.APISlots = 1 }, []AdmissionHint{a, a}, 1},
		"new adaptive pool":    {func(*ProfileSettings) {}, []AdmissionHint{a, a}, 2},
		"only the user's caps": {func(s *ProfileSettings) { s.APISlots = 0 }, []AdmissionHint{a, a, a, a, a}, 4},
		"adaptive off":         {func(s *ProfileSettings) { s.Adaptive.Enabled = false }, []AdmissionHint{a, a}, 2},
		"shared api cap": {func(*ProfileSettings) {}, []AdmissionHint{
			{ConnBucket: "a", PoolKey: "pa", APIID: "api", APIMaxConcurrency: 1},
			{ConnBucket: "b", PoolKey: "pb", APIID: "api", APIMaxConcurrency: 1},
		}, 1},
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

// TestAPICapCoversItsConnections proves the API cap counts calls over all of
// its connections, for auxiliary calls and running jobs alike.
func TestAPICapCoversItsConnections(t *testing.T) {
	settings := defaultProfileSettings()
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run,
		resolver: func(context.Context, ConnectionQuery) (ResolvedConnection, error) {
			return ResolvedConnection{ConnectionID: "a", Snapshot: provider.ConnectionSnapshot{
				ID: "a", ProviderIdentityKey: "pa", APIID: "api", APIMaxConcurrency: 1,
			}}, nil
		}})
	b := AdmissionHint{ConnBucket: "b", PoolKey: "pb", APIID: "api", APIMaxConcurrency: 1}
	lease, err := env.mgr.admitAuxiliary(b, settings)
	if err != nil {
		t.Fatalf("first call: %v", err)
	}
	res := env.mustSubmit(SubmitRequest{
		Owner: chatOwner(env.newChat("api")), Type: "send",
		Payload: payloadOf(t, map[string]any{"text": "hi"}), IdempotencyKey: "api-1",
	})
	if res.Action.State != stateQueued {
		t.Fatalf("job on the API's other connection = %+v, want queued", res.Action)
	}
	env.mgr.releaseAuxiliary(lease)
	env.waitFor("job running", func() bool { return gate.count() == 1 })
	if _, err := env.mgr.admitAuxiliary(b, settings); err == nil {
		t.Fatal("auxiliary call admitted beside the running job over the API cap")
	}
}

// TestConnectionCapIgnoresOtherConnectionsInThePool proves a connection's cap
// is compared with its own calls, not with everything in a shared pool.
func TestConnectionCapIgnoresOtherConnectionsInThePool(t *testing.T) {
	settings := defaultProfileSettings()
	env := newTestEnv(t, envConfig{settings: &settings})
	a := AdmissionHint{ConnBucket: "a", PoolKey: "p"}
	b := AdmissionHint{ConnBucket: "b", PoolKey: "p", MaxConcurrency: 1}
	for i, hint := range []AdmissionHint{a, a, b} {
		lease, err := env.mgr.admitAuxiliary(hint, settings)
		if err != nil {
			t.Fatalf("call %d: %v", i, err)
		}
		defer env.mgr.releaseAuxiliary(lease)
	}
	if _, err := env.mgr.admitAuxiliary(b, settings); err == nil {
		t.Fatal("second call on b admitted over its own cap")
	}
}

// Between the check of the limits and the start of the job, a call outside of
// jobs must not get the last place.
func TestStartingJobHoldsItsPlace(t *testing.T) {
	settings := defaultProfileSettings()
	hint := AdmissionHint{ConnBucket: "conn-a", PoolKey: "pool-a", APIID: "api-a", MaxConcurrency: 1, APIMaxConcurrency: 1}
	runner := newGateRunner(false)
	var env *testEnv
	var during error
	refuse := true
	env = newTestEnv(t, envConfig{
		settings:      &settings,
		textRun:       runner.run,
		admissionHint: func(context.Context, AdmissionHintRequest) (AdmissionHint, error) { return hint, nil },
		jobHold: func() (func(), bool) {
			var lease auxLease
			if lease, during = env.mgr.admitAuxiliary(hint, settings); during == nil {
				defer env.mgr.releaseAuxiliary(lease)
			}
			return func() {}, !refuse
		},
	})
	t.Cleanup(runner.releaseAll)
	owner := chatOwner(env.newChat("place"))
	env.mustSubmit(SubmitRequest{Owner: owner, Type: "send", Payload: payloadOf(t, map[string]any{"text": "hi"}), IdempotencyKey: "place-1"})
	if during == nil {
		t.Fatal("an auxiliary call took the place of a job that was starting")
	}
	// A start that fails gives the place back.
	lease, err := env.mgr.admitAuxiliary(hint, settings)
	if err != nil {
		t.Fatalf("place after a failed start: %v", err)
	}
	refuse = false
	env.mgr.releaseAuxiliary(lease)
	env.waitFor("job running", func() bool { return runner.count() == 1 })
	env.mgr.mu.Lock()
	rm, active := env.mgr.runningMetricsLocked(), env.mgr.pools["pool-a"].active
	env.mgr.mu.Unlock()
	if rm.count != 1 || rm.connCounts["conn-a"] != 1 || rm.apiCounts["api-a"] != 1 || active != 1 {
		t.Fatalf("running job counts as %+v, pool %d, want 1 each", rm, active)
	}
}
