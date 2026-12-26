package generation

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/provider"
)

func TestSchedulerPriorityAndFIFO(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 1
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})

	imageStarted := make(chan string, 4)
	imageRelease := make(chan struct{})
	released := false
	defer func() {
		if !released {
			close(imageRelease)
		}
	}()
	if err := env.mgr.RegisterExecutor(KindImage, funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		imageStarted <- job.ID()
		select {
		case <-imageRelease:
			return map[string]any{"image": job.ID()}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})); err != nil {
		t.Fatalf("register image executor: %v", err)
	}

	chatA := env.newChat("blocker")
	chatB := env.newChat("image")
	chatC := env.newChat("text1")
	chatD := env.newChat("text2")
	ctx := context.Background()

	blocker := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatA), Type: "send", Payload: json.RawMessage(`{"text":"block"}`), IdempotencyKey: "a1"})
	env.waitFor("blocker started", func() bool { return gate.count() == 1 })
	env.clock.Advance(time.Millisecond)

	// Image is submitted first but has lower priority than text.
	imgRes := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatB), Type: "image", Payload: json.RawMessage(`{"anchor_turn_id":"t1"}`), IdempotencyKey: "b1"})
	if imgRes.Action.State != stateQueued || imgRes.JobID != "" {
		t.Fatalf("image action = %+v, want queued", imgRes)
	}
	env.clock.Advance(time.Millisecond)
	textC := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatC), Type: "send", Payload: json.RawMessage(`{"text":"c"}`), IdempotencyKey: "c1"})
	env.clock.Advance(time.Millisecond)
	textD := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatD), Type: "send", Payload: json.RawMessage(`{"text":"d"}`), IdempotencyKey: "d1"})
	if textC.Action.State != stateQueued || textD.Action.State != stateQueued {
		t.Fatalf("text actions should be queued: %+v %+v", textC.Action, textD.Action)
	}
	if gate.count() != 1 {
		t.Fatalf("queued actions started while slot full: calls=%d", gate.count())
	}
	// ActiveJobsForOwner surfaces only running jobs; queued actions are carried
	// by durable action records (no empty-id synthetic job views).
	viewsB := env.mgr.ActiveJobsForOwner(chatOwner(chatB))
	if len(viewsB) != 0 {
		t.Fatalf("queued owner job views = %+v, want none", viewsB)
	}
	viewsA := env.mgr.ActiveJobsForOwner(chatOwner(chatA))
	if len(viewsA) != 1 || viewsA[0].State != stateRunning || viewsA[0].ID != blocker.JobID {
		t.Fatalf("running owner views = %+v", viewsA)
	}

	// Release blocker: text C (higher priority than image, FIFO before D) starts.
	gate.release(0)
	env.waitFor("text C started", func() bool { return gate.count() == 2 })
	select {
	case id := <-imageStarted:
		t.Fatalf("image started before queued text: %s", id)
	default:
	}
	if gate.count() != 2 {
		t.Fatalf("text D started before C finished: calls=%d", gate.count())
	}

	// Release C: text D (priority 0) still precedes image B (priority 2).
	gate.release(1)
	env.waitFor("text D started", func() bool { return gate.count() == 3 })
	select {
	case id := <-imageStarted:
		t.Fatalf("image started before text D: %s", id)
	default:
	}

	// Release D: image B finally starts.
	gate.release(2)
	var imgJobID string
	select {
	case imgJobID = <-imageStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("image job did not start")
	}
	close(imageRelease)
	released = true
	env.waitFor("image done", func() bool {
		act, err := env.mgr.GetAction(ctx, chatOwner(chatB), imgRes.Action.ID)
		return err == nil && act.State == stateDone
	})
	view, err := env.mgr.GetJob(ctx, imgJobID)
	if err != nil || view.State != stateDone || view.Kind != KindImage || view.Priority != 2 {
		t.Fatalf("image job view = %+v err=%v", view, err)
	}
	for _, id := range []string{blocker.Action.ID, textC.Action.ID, textD.Action.ID} {
		_ = id
	}
}

func TestAdaptivePoolHelpers(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 5
	settings.ConnectionSlots = 5
	settings.Adaptive = AdaptiveSettings{
		Enabled:             true,
		MinConcurrency:      1,
		PoolMax:             3,
		IncrementTimerSecs:  10,
		InitialCooldownSecs: 2,
		MaxCooldownSecs:     5,
		MaxRetryWaitSecs:    10,
		MaxAttempts:         3,
	}
	env := newTestEnv(t, envConfig{settings: &settings})
	mgr := env.mgr
	key := "pool-1"

	// Each NoteThrottle call is one throttle: cooldown doubles once per call
	// and the pool wait is the current cooldown before the doubling.
	wait := mgr.NoteThrottle(key, 500*time.Millisecond, true)
	if wait != 2*time.Second {
		t.Fatalf("first throttle wait = %v, want 2s", wait)
	}
	mgr.mu.Lock()
	p := mgr.pools[key]
	if p == nil {
		mgr.mu.Unlock()
		t.Fatal("pool not created")
	}
	if p.currentCooldown != 4000 {
		mgr.mu.Unlock()
		t.Fatalf("currentCooldown after first throttle = %d, want 4000", p.currentCooldown)
	}
	if p.cooldownUntil != env.clock.Now().UnixMilli()+2000 {
		mgr.mu.Unlock()
		t.Fatalf("cooldownUntil = %d", p.cooldownUntil)
	}
	mgr.mu.Unlock()

	// A second throttle call doubles the cooldown once (no duplicate dedupe).
	env.clock.Advance(3 * time.Second)
	if second := mgr.NoteThrottle(key, 500*time.Millisecond, false); second != 4*time.Second {
		t.Fatalf("second throttle wait = %v, want 4s", second)
	}
	mgr.mu.Lock()
	if mgr.pools[key].currentCooldown != 5000 {
		mgr.mu.Unlock()
		t.Fatalf("cooldown after second throttle = %d, want capped 5000", mgr.pools[key].currentCooldown)
	}
	if mgr.pools[key].cooldownUntil != env.clock.Now().UnixMilli()+4000 {
		mgr.mu.Unlock()
		t.Fatalf("cooldownUntil after second throttle = %d", mgr.pools[key].cooldownUntil)
	}
	mgr.mu.Unlock()

	env.clock.Advance(6 * time.Second)
	if third := mgr.NoteThrottle(key, 1*time.Second, true); third != 5*time.Second {
		t.Fatalf("third throttle wait = %v, want 5s", third)
	}
	mgr.mu.Lock()
	if mgr.pools[key].currentCooldown != 5000 {
		mgr.mu.Unlock()
		t.Fatalf("cooldown after third throttle = %d, want capped 5000", mgr.pools[key].currentCooldown)
	}
	mgr.mu.Unlock()

	// Retry-after is clamped by max_retry_wait_secs.
	if w := mgr.NoteThrottle("pool-clamp", 20*time.Second, true); w != 10*time.Second {
		t.Fatalf("clamped wait = %v, want 10s", w)
	}

	// Success decays the cooldown backoff to the initial value.
	mgr.NoteSuccess(key)
	mgr.mu.Lock()
	if mgr.pools[key].currentCooldown != 2000 {
		mgr.mu.Unlock()
		t.Fatalf("cooldown after success = %d, want 2000", mgr.pools[key].currentCooldown)
	}
	mgr.mu.Unlock()

	// Increment timer grows a lowered pool limit up to pool_max.
	mgr.mu.Lock()
	mgr.pools[key].limit = 1
	mgr.mu.Unlock()
	env.clock.Advance(10 * time.Second) // the raise restarts at each refusal
	mgr.NoteSuccess(key)
	mgr.mu.Lock()
	if mgr.pools[key].limit != 2 {
		mgr.mu.Unlock()
		t.Fatalf("pool limit after first increment = %d, want 2", mgr.pools[key].limit)
	}
	mgr.mu.Unlock()
	env.clock.Advance(10 * time.Second)
	mgr.NoteSuccess(key)
	mgr.mu.Lock()
	if mgr.pools[key].limit != 3 {
		mgr.mu.Unlock()
		t.Fatalf("pool limit after second increment = %d, want 3", mgr.pools[key].limit)
	}
	mgr.mu.Unlock()
	env.clock.Advance(10 * time.Second)
	mgr.NoteSuccess(key)
	mgr.mu.Lock()
	if mgr.pools[key].limit != 3 {
		mgr.mu.Unlock()
		t.Fatalf("pool limit exceeded pool_max: %d", mgr.pools[key].limit)
	}
	mgr.mu.Unlock()
}

func TestAdaptivePoolAdmissionAndGrowth(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 5
	settings.ConnectionSlots = 2
	settings.Adaptive = AdaptiveSettings{
		Enabled:             true,
		MinConcurrency:      1,
		PoolMax:             4,
		IncrementTimerSecs:  10,
		InitialCooldownSecs: 2,
		MaxCooldownSecs:     5,
		MaxRetryWaitSecs:    10,
		MaxAttempts:         3,
	}
	gate := newGateRunner(false)
	defer gate.releaseAll()
	resolver := func(ctx context.Context, q ConnectionQuery) (ResolvedConnection, error) {
		return ResolvedConnection{
			ConnectionID: "conn1",
			Snapshot: provider.ConnectionSnapshot{
				ID:                  "conn1",
				ProviderIdentityKey: "ident1",
				MaxConcurrency:      2,
			},
		}, nil
	}
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run, resolver: resolver})
	ctx := context.Background()
	// Two calls, one refused: the pool takes one at a time. Wait out its cooldown.
	env.mgr.mu.Lock()
	pool := env.mgr.ensurePoolLocked("ident1", settings, env.mgr.nowMs())
	pool.active = 2
	env.mgr.mu.Unlock()
	env.mgr.NoteThrottle("ident1", 0, true)
	env.mgr.mu.Lock()
	pool.active = 0
	env.mgr.mu.Unlock()
	env.clock.Advance(3 * time.Second)
	chatA := env.newChat("pa")
	chatB := env.newChat("pb")

	a := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatA), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a1"})
	if a.Action.State != stateRunning {
		t.Fatalf("A = %+v, want running", a)
	}
	env.waitFor("A started", func() bool { return gate.count() == 1 })
	b := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatB), Type: "send", Payload: json.RawMessage(`{"text":"b"}`), IdempotencyKey: "b1"})
	if b.Action.State != stateQueued || b.JobID != "" {
		t.Fatalf("B = %+v, want queued behind adaptive pool limit 1", b)
	}
	time.Sleep(20 * time.Millisecond)
	if gate.count() != 1 {
		t.Fatalf("B started while pool limit was 1: calls=%d", gate.count())
	}

	env.clock.Advance(10 * time.Second)
	gate.release(0)
	env.waitFor("B started after A success and timer", func() bool { return gate.count() == 2 })
	bAct, err := env.mgr.GetAction(ctx, chatOwner(chatB), b.Action.ID)
	if err != nil || bAct.State != stateRunning || bAct.JobID == "" {
		t.Fatalf("B action = %+v err=%v", bAct, err)
	}
	gate.release(1)
	env.waitFor("B done", func() bool {
		act, err := env.mgr.GetAction(ctx, chatOwner(chatB), b.Action.ID)
		return err == nil && act.State == stateDone
	})
}

func TestConnectionSlotsAndMaxConcurrency(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 5
	settings.ConnectionSlots = 2
	settings.Adaptive.Enabled = false
	gate := newGateRunner(false)
	defer gate.releaseAll()
	resolver := func(ctx context.Context, q ConnectionQuery) (ResolvedConnection, error) {
		return ResolvedConnection{
			ConnectionID: "conn1",
			Snapshot: provider.ConnectionSnapshot{
				ID:                  "conn1",
				ProviderIdentityKey: "ident1",
				MaxConcurrency:      1,
			},
		}, nil
	}
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run, resolver: resolver})
	ctx := context.Background()
	chatA := env.newChat("ca")
	chatB := env.newChat("cb")

	a := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatA), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a1"})
	env.waitFor("A started", func() bool { return gate.count() == 1 })
	// max_concurrency=1 bounds connection_slots=2 to one running job.
	b := env.mustSubmit(SubmitRequest{Owner: chatOwner(chatB), Type: "send", Payload: json.RawMessage(`{"text":"b"}`), IdempotencyKey: "b1"})
	if b.Action.State != stateQueued || b.JobID != "" {
		t.Fatalf("B = %+v, want queued behind connection max_concurrency 1", b)
	}
	time.Sleep(20 * time.Millisecond)
	if gate.count() != 1 {
		t.Fatalf("B started despite connection limit: calls=%d", gate.count())
	}
	gate.release(0)
	env.waitFor("B started after A finished", func() bool { return gate.count() == 2 })
	gate.release(1)
	env.waitFor("B done", func() bool {
		act, err := env.mgr.GetAction(ctx, chatOwner(chatB), b.Action.ID)
		return err == nil && act.State == stateDone
	})
	_ = a
}

// TestSchedulerRunsWhenItsTimerFires proves queued work starts once a pool
// cooldown ends, also when a wake interrupted the wait, with nothing else
// waking the scheduler.
func TestSchedulerRunsWhenItsTimerFires(t *testing.T) {
	for name, wake := range map[string]bool{"timer": false, "wake during the wait": true} {
		t.Run(name, func(t *testing.T) {
			settings := defaultProfileSettings()
			settings.Adaptive.InitialCooldownSecs = 1
			gate := newGateRunner(false)
			defer gate.releaseAll()
			env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run,
				resolver: func(context.Context, ConnectionQuery) (ResolvedConnection, error) {
					return ResolvedConnection{ConnectionID: "c", Snapshot: provider.ConnectionSnapshot{ID: "c", ProviderIdentityKey: "p"}}, nil
				}})
			env.mgr.NoteThrottle("p", 0, true)
			res := env.mustSubmit(SubmitRequest{
				Owner: chatOwner(env.newChat("cool")), Type: "send",
				Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a",
			})
			if res.Action.State != stateQueued {
				t.Fatalf("action = %+v, want queued during the cooldown", res.Action)
			}
			if wake {
				time.Sleep(50 * time.Millisecond)
				env.mgr.wake()
				time.Sleep(50 * time.Millisecond)
			}
			env.clock.Advance(1100 * time.Millisecond)
			env.waitFor("queued reply started", func() bool { return gate.count() == 1 })
		})
	}
}

func TestRetryAfterHoldsThePool(t *testing.T) {
	settings := defaultProfileSettings() // cooldown 5s, longest wait 60s
	env := newTestEnv(t, envConfig{settings: &settings})
	cooling := func() time.Duration {
		env.mgr.mu.Lock()
		defer env.mgr.mu.Unlock()
		return time.Duration(env.mgr.pools["p"].cooldownUntil-env.mgr.nowMs()) * time.Millisecond
	}
	for _, step := range []struct{ retryAfter, want time.Duration }{
		{20 * time.Second, 20 * time.Second},
		{2 * time.Second, 20 * time.Second}, // same burst, shorter: unchanged
		{30 * time.Second, 30 * time.Second},
		{10 * time.Minute, time.Minute},
	} {
		if wait := env.mgr.NoteThrottle("p", step.retryAfter, true); wait != step.want || cooling() != step.want {
			t.Fatalf("Retry-After %v: wait %v, pool cooling %v, want %v", step.retryAfter, wait, cooling(), step.want)
		}
	}
}

func TestPoolRecoversForElapsedTime(t *testing.T) {
	settings := defaultProfileSettings() // one step per 60s
	settings.Adaptive.PoolMax = 32       // a ceiling to recover to
	p := &poolState{limit: 1, lastIncrement: 1000}
	tickPoolLocked(p, settings, 1000+150_000)
	if p.limit != 3 || p.lastIncrement != 1000+120_000 {
		t.Fatalf("after 150s: limit %d, last raise %d; want 3 and the remainder kept", p.limit, p.lastIncrement)
	}
	tickPoolLocked(p, settings, 1000+24*3600*1000)
	if p.limit != settings.Adaptive.PoolMax {
		t.Fatalf("after a day: limit %d, want pool_max", p.limit)
	}
}

func TestThrottleLowersPoolBelowRefusedCalls(t *testing.T) {
	settings := defaultProfileSettings()
	settings.Adaptive.PoolMax = 32 // a ceiling to recover to
	env := newTestEnv(t, envConfig{settings: &settings})
	mgr := env.mgr
	limit := func(active int) int {
		mgr.mu.Lock()
		defer mgr.mu.Unlock()
		p := mgr.ensurePoolLocked("p", settings, mgr.nowMs())
		p.active = active
		return p.limit
	}
	if got := limit(4); got != settings.Adaptive.PoolMax {
		t.Fatalf("new pool limit = %d, want pool_max", got)
	}
	// One burst of refusals counts once.
	mgr.NoteThrottle("p", 0, true)
	mgr.NoteThrottle("p", 0, true)
	if got := limit(4); got != 3 {
		t.Fatalf("limit after a burst = %d, want 3", got)
	}
	env.clock.Advance(20 * time.Second)
	limit(3)
	mgr.NoteThrottle("p", 0, true)
	if got := limit(1); got != 2 {
		t.Fatalf("limit after a second burst = %d, want 2", got)
	}
	env.clock.Advance(20 * time.Second)
	mgr.NoteThrottle("p", 0, false)
	if got := limit(1); got != 2 {
		t.Fatalf("limit after a failure that was no refusal = %d, want 2", got)
	}
	// A call refused on its own says nothing about how many fit.
	env.clock.Advance(20 * time.Second)
	mgr.NoteThrottle("p", 0, true)
	if got := limit(1); got != 2 {
		t.Fatalf("limit after a lone refusal = %d, want 2", got)
	}
}
