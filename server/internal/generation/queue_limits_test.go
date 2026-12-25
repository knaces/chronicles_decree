package generation

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

type timedStream struct {
	dur  time.Duration
	sent bool
	end  func()
}

func (s *timedStream) Next(ctx context.Context) (api.StreamEvent, error) {
	if !s.sent {
		s.sent = true
		return api.StreamEvent{Kind: "text", Text: "x"}, nil
	}
	time.Sleep(s.dur)
	return api.StreamEvent{}, io.EOF
}
func (s *timedStream) Close() error     { s.end(); return nil }
func (s *timedStream) Meta() StreamMeta { return StreamMeta{} }

func poolManager(settings ProfileSettings) *Manager {
	return &Manager{clock: time.Now, pools: map[string]*poolState{}, capacityWait: make(chan struct{}),
		opts: Options{ProfileSettings: func(context.Context) (ProfileSettings, error) { return settings, nil }}}
}

// One refused call that then succeeds leaves a 6 member party parallel.
func TestLoneRefusalKeepsPartyParallel(t *testing.T) {
	for _, status := range []int{429, 500, 502} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				m := poolManager(defaultProfileSettings())
				n := 0
				out := StreamWithPreDeltaRetry(PreDeltaCall{Context: t.Context(), IdentityKey: "p", Adaptive: defaultProfileSettings().Adaptive,
					Enter: m.EnterPool, NoteThrottle: m.NoteThrottle, NoteSuccess: m.NoteSuccess,
					Open: func(context.Context) (PreDeltaStream, error) {
						if n++; n == 1 {
							return nil, &api.UpstreamError{Status: status}
						}
						return &timedStream{dur: 20 * time.Second, end: func() {}}, nil
					}})
				if out.Err != nil {
					t.Fatal(out.Err)
				}
				h := AdmissionHint{ConnBucket: "c", PoolKey: "p"}
				hints := []AdmissionHint{h, h, h, h, h, h}
				start := time.Now()
				t.Logf("right after the successful reply: %d of 6 members may run at once", m.concurrentCalls(t.Context(), hints))
				if m.concurrentCalls(t.Context(), hints) < 6 {
					for m.concurrentCalls(t.Context(), hints) < 6 {
						time.Sleep(time.Second)
					}
					t.Errorf("all 6 together only after %v idle", time.Since(start))
				}
			})
		})
	}
}

// N members, a provider that accepts `accept` concurrent calls.
func TestRefusedBurstSettlesOnAcceptedCalls(t *testing.T) {
	for _, tc := range []struct {
		members, accept int
		dur             time.Duration
	}{{4, 1, 30 * time.Second}, {6, 2, 30 * time.Second}, {8, 2, 30 * time.Second}, {8, 2, 60 * time.Second}, {12, 4, 45 * time.Second}} {
		t.Run(fmt.Sprintf("%d_members_cap_%d_%v", tc.members, tc.accept, tc.dur), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				m := poolManager(defaultProfileSettings())
				var mu sync.Mutex
				active, failed, reqs := 0, 0, 0
				start := time.Now()
				var wg sync.WaitGroup
				for range tc.members {
					wg.Go(func() {
						out := StreamWithPreDeltaRetry(PreDeltaCall{Context: t.Context(), IdentityKey: "p", Adaptive: defaultProfileSettings().Adaptive,
							Enter: m.EnterPool, NoteThrottle: m.NoteThrottle, NoteSuccess: m.NoteSuccess,
							Open: func(context.Context) (PreDeltaStream, error) {
								time.Sleep(200 * time.Millisecond)
								mu.Lock()
								defer mu.Unlock()
								reqs++
								if active >= tc.accept {
									return nil, &api.UpstreamError{Status: 429}
								}
								active++
								return &timedStream{dur: tc.dur, end: func() { mu.Lock(); active--; mu.Unlock() }}, nil
							}})
						if out.Err != nil {
							mu.Lock()
							failed++
							mu.Unlock()
						}
					})
				}
				wg.Wait()
				t.Logf("requests=%d elapsed=%v failed=%d", reqs, time.Since(start), failed)
				if failed > 0 {
					t.Errorf("%d of %d members lost their reply to a provider that only wanted fewer at once", failed, tc.members)
				}
			})
		})
	}
}

// A queued action goes with its deleted chat and frees its queue place.
func TestDeletedChatDropsQueuedAction(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 1
	settings.MaxGlobalJobs = 3
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
	ctx := context.Background()
	send := func(id, key string) (SubmitResult, error) {
		return env.mgr.Submit(ctx, SubmitRequest{Owner: chatOwner(id), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: key})
	}
	blocker := env.newChat("blocker")
	if _, err := send(blocker, "b"); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		id := env.newChat(fmt.Sprint("victim", i))
		if _, err := send(id, "k"); err != nil {
			t.Fatal(err)
		}
		c, err := env.chats.Get(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if err := env.chats.Delete(ctx, id, c.Revision); err != nil {
			t.Fatalf("delete refused (fine): %v", err)
		}
	}
	gate.release(0)
	env.waitFor("idle", func() bool { return len(env.mgr.ActiveJobsForOwner(chatOwner(blocker))) == 0 })
	time.Sleep(200 * time.Millisecond)
	env.mgr.mu.Lock()
	left := len(env.mgr.actions)
	env.mgr.mu.Unlock()
	t.Logf("nothing is running; in-memory queued actions=%d, chatActiveTotal=%d", left, env.mgr.chatActiveTotal())
	if left != 0 {
		t.Errorf("zombie actions: %d", left)
	}
	if _, err := send(blocker, "again1"); err != nil {
		t.Errorf("send 1: %v", err)
	}
	if _, err := send(env.newChat("other"), "again2"); err != nil {
		t.Errorf("send with one job running, limit 3: %v", err)
	}
}

// A profile reset with a queued guided action leaves the guided queue usable.
func TestProfileResetDropsQueuedGuided(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 1
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
	ran := make(chan string, 8)
	_ = env.mgr.RegisterExecutor(KindGuided, funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
		ran <- job.ActionID()
		return nil, nil
	}))
	ctx := context.Background()
	env.mustSubmit(SubmitRequest{Owner: chatOwner(env.newChat("b")), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "b"})
	env.waitFor("the blocking job", func() bool { return gate.count() == 1 }) // else release(0) finds nothing
	g := func(key string) (SubmitResult, error) {
		return env.mgr.Submit(ctx, SubmitRequest{Owner: Owner{Kind: OwnerGuided}, Type: "card", Payload: json.RawMessage(`{"kind":"x"}`), IdempotencyKey: key})
	}
	if _, err := g("g0"); err != nil {
		t.Fatal(err)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error { return env.mgr.DeleteAllOwnerActionsTx(ctx, tx) }); err != nil {
		t.Fatal(err)
	}
	gate.release(0)
	time.Sleep(200 * time.Millisecond)
	for i := 1; i <= 3; i++ {
		res, err := g(fmt.Sprint("g", i))
		if err != nil {
			t.Errorf("guided %d after reset: %v", i, err)
			continue
		}
		select {
		case <-ran:
			time.Sleep(50 * time.Millisecond)
		case <-time.After(time.Second):
			t.Errorf("guided %d after reset never ran: state %s", i, res.Action.State)
		}
	}
}

// A finished job keeps only its terminal event and leaves the root context.
func TestFinishedJobDropsEventLog(t *testing.T) {
	env := newTestEnv(t, envConfig{deltaFlush: -1, textRun: func(ctx context.Context, h *JobHandle) (map[string]any, error) {
		for range 1500 {
			h.job.emitDelta("main", "some words ")
		}
		return nil, nil
	}})
	res := env.mustSubmit(SubmitRequest{Owner: chatOwner(env.newChat("a")), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a"})
	env.waitFor("done", func() bool { v, _ := env.mgr.GetJob(context.Background(), res.JobID); return v.State == stateDone })
	env.clock.Advance(24 * time.Hour)
	_, _ = env.mgr.GetJob(context.Background(), res.JobID)
	j := env.jobPointer(res.JobID)
	size := 0
	for _, e := range j.events {
		size += len(e.data) + 48
	}
	t.Logf("a day later: events=%d bytes=%d ctxErr=%v", len(j.events), size, j.ctx.Err())
	if len(j.events) > 10 || j.ctx.Err() == nil {
		t.Error("log and job context retained")
	}
}

// A cooldown that ends between the checks and the timer still wakes the queue.
func TestCooldownEndingDuringPassSetsTimer(t *testing.T) {
	settings := defaultProfileSettings()
	gate := newGateRunner(false)
	defer gate.releaseAll()
	var env *testEnv
	var mu sync.Mutex
	cross := false
	chatIDs := map[string]string{}
	env = newTestEnv(t, envConfig{settings: &settings, textRun: gate.run,
		resolver: func(_ context.Context, q ConnectionQuery) (ResolvedConnection, error) {
			mu.Lock()
			defer mu.Unlock()
			if q.ChatID == chatIDs["b"] {
				if cross {
					env.clock.Advance(time.Millisecond)
				}
				return ResolvedConnection{ConnectionID: "full", Snapshot: provider.ConnectionSnapshot{ID: "full", MaxConcurrency: 1}}, nil
			}
			return ResolvedConnection{ConnectionID: "c", Snapshot: provider.ConnectionSnapshot{ID: "c", ProviderIdentityKey: "p"}}, nil
		}})
	lease, err := env.mgr.admitAuxiliary(AdmissionHint{ConnBucket: "full", MaxConcurrency: 1}, settings)
	if err != nil {
		t.Fatal(err)
	}
	defer env.mgr.releaseAuxiliary(lease)
	env.mgr.NoteThrottle("p", 0, true)
	a, b := env.newChat("a"), env.newChat("b")
	mu.Lock()
	chatIDs["b"] = b
	mu.Unlock()
	env.mustSubmit(SubmitRequest{Owner: chatOwner(a), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "a"})
	env.clock.Advance(time.Millisecond)
	env.mustSubmit(SubmitRequest{Owner: chatOwner(b), Type: "send", Payload: json.RawMessage(`{"text":"a"}`), IdempotencyKey: "b"})
	time.Sleep(100 * time.Millisecond)
	env.clock.Advance(4998 * time.Millisecond) // one ms of cooldown left
	mu.Lock()
	cross = true
	mu.Unlock()
	d := env.mgr.runSchedule()
	mu.Lock()
	cross = false
	mu.Unlock()
	if gate.count() == 0 && d == 0 {
		t.Errorf("action still queued, its pool is free, and the scheduler asked for no timer")
	}
	t.Logf("delay=%v started=%d", d, gate.count())
}

// Without a ceiling only the provider's refusals limit a pool.
func TestPoolWithoutCeiling(t *testing.T) {
	settings := defaultProfileSettings()
	settings.Adaptive.PoolMax = 0
	synctest.Test(t, func(t *testing.T) {
		m := poolManager(normalizeProfileSettings(settings))
		var leave []func()
		for range 100 {
			done, err := m.EnterPool(t.Context(), "p")
			if err != nil {
				t.Fatal(err)
			}
			leave = append(leave, done)
		}
		m.NoteThrottle("p", 0, true)
		if got := m.pools["p"].limit; got != 99 {
			t.Fatalf("limit after a refusal = %d, want 99", got)
		}
		for _, done := range leave {
			done()
		}
		time.Sleep(10 * time.Minute)
		m.NoteSuccess("p")
		if got := m.pools["p"].limit; got != 109 {
			t.Fatalf("limit ten minutes later = %d, want 109", got)
		}
	})
}
