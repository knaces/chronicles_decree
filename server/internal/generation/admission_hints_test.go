package generation

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestProviderJobAdmissionHintsApplyConnectionAndPoolCaps(t *testing.T) {
	cases := []struct {
		name     string
		settings func() ProfileSettings
	}{
		{
			name: "connection slot caps guided behind image",
			settings: func() ProfileSettings {
				s := defaultProfileSettings()
				s.APISlots = 5
				s.ConnectionSlots = 1
				s.Adaptive.Enabled = false
				return s
			},
		},
		{
			name: "pool cap caps guided behind image",
			settings: func() ProfileSettings {
				s := defaultProfileSettings()
				s.APISlots = 5
				s.ConnectionSlots = 5
				s.Adaptive = AdaptiveSettings{
					Enabled: true, MinConcurrency: 1, PoolMax: 1,
					IncrementTimerSecs: 3600, InitialCooldownSecs: 5,
					MaxCooldownSecs: 60, MaxRetryWaitSecs: 60, MaxAttempts: 3,
				}
				return s
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			settings := tc.settings()
			started := make(chan string, 8)
			release := make(chan struct{})
			exec := funcExecutor(func(ctx context.Context, job *JobHandle) (map[string]any, error) {
				started <- string(job.Kind())
				select {
				case <-release:
					return map[string]any{"ok": true}, nil
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			})
			env := newTestEnv(t, envConfig{
				settings: &settings,
				admissionHint: func(ctx context.Context, req AdmissionHintRequest) (AdmissionHint, error) {
					switch req.Kind {
					case KindImage, KindGuided:
						return AdmissionHint{ConnBucket: "shared-conn", PoolKey: "shared-pool", MaxConcurrency: 5}, nil
					}
					return AdmissionHint{}, nil
				},
			})
			if err := env.mgr.RegisterExecutor(KindImage, exec); err != nil {
				t.Fatalf("RegisterExecutor image: %v", err)
			}
			if err := env.mgr.RegisterExecutor(KindGuided, exec); err != nil {
				t.Fatalf("RegisterExecutor guided: %v", err)
			}
			chatID := env.newChat("hints")
			img := env.mustSubmit(SubmitRequest{
				Owner:          chatOwner(chatID),
				Type:           "image",
				Payload:        json.RawMessage(`{"mode":"raw","prompt":"cat"}`),
				IdempotencyKey: "img-hint-1",
			})
			if img.Action.State != stateRunning || img.JobID == "" {
				t.Fatalf("image action = %+v, want running with hint", img.Action)
			}
			select {
			case kind := <-started:
				if kind != string(KindImage) {
					t.Fatalf("started kind = %q, want image", kind)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("image job did not start")
			}

			guided := Owner{Kind: OwnerGuided}
			g := env.mustSubmit(SubmitRequest{
				Owner:          guided,
				Type:           "card",
				Payload:        json.RawMessage(`{"kind":"universe","brief":"world"}`),
				IdempotencyKey: "guided-hint-1",
			})
			if g.Action.State != stateQueued || g.JobID != "" {
				t.Fatalf("guided action = %+v, want queued behind shared connection/pool", g.Action)
			}
			select {
			case kind := <-started:
				t.Fatalf("guided started while shared cap full: %s", kind)
			case <-time.After(20 * time.Millisecond):
			}

			close(release)
			env.waitFor("image done", func() bool {
				act, err := env.mgr.GetAction(context.Background(), chatOwner(chatID), img.Action.ID)
				return err == nil && act.State == stateDone
			})
			env.waitFor("guided done", func() bool {
				act, err := env.mgr.GetAction(context.Background(), guided, g.Action.ID)
				return err == nil && act.State == stateDone
			})
		})
	}
}

func TestEmitThrottledDoesNotDoubleAccountPool(t *testing.T) {
	settings := defaultProfileSettings()
	settings.APISlots = 5
	settings.Adaptive = AdaptiveSettings{
		Enabled: true, MinConcurrency: 1, PoolMax: 4,
		IncrementTimerSecs: 60, InitialCooldownSecs: 5,
		MaxCooldownSecs: 60, MaxRetryWaitSecs: 60, MaxAttempts: 3,
	}
	gate := newGateRunner(false)
	defer gate.releaseAll()
	env := newTestEnv(t, envConfig{settings: &settings, textRun: gate.run})
	chatID := env.newChat("throttle-accounting")
	res := env.mustSubmit(SubmitRequest{
		Owner:          chatOwner(chatID),
		Type:           "send",
		Payload:        json.RawMessage(`{"text":"hi"}`),
		IdempotencyKey: "throttle-1",
	})
	env.waitFor("job started", func() bool { return gate.count() == 1 })

	key := "pool-throttle"
	if wait := env.mgr.NoteThrottle(key, 0, false); wait != 5*time.Second {
		t.Fatalf("first throttle wait = %v, want 5s", wait)
	}
	env.mgr.mu.Lock()
	pool := env.mgr.pools[key]
	if pool == nil {
		env.mgr.mu.Unlock()
		t.Fatal("pool missing after NoteThrottle")
	}
	beforeCooldown := pool.currentCooldown
	beforeUntil := pool.cooldownUntil
	env.mgr.mu.Unlock()
	if beforeCooldown != 10000 {
		t.Fatalf("currentCooldown after one throttle = %d, want 10000", beforeCooldown)
	}

	// Emitting the throttled event records event/job retry fields only; it
	// must not apply a second throttle to any pool.
	j := env.jobPointer(res.JobID)
	env.mgr.mu.Lock()
	j.poolKey = key
	env.mgr.mu.Unlock()
	j.emitThrottled(1, 7, true)
	env.mgr.mu.Lock()
	afterCooldown := env.mgr.pools[key].currentCooldown
	afterUntil := env.mgr.pools[key].cooldownUntil
	env.mgr.mu.Unlock()
	if afterCooldown != beforeCooldown || afterUntil != beforeUntil {
		t.Fatalf("emitThrottled mutated pool: cooldown %d->%d until %d->%d",
			beforeCooldown, afterCooldown, beforeUntil, afterUntil)
	}
	view, err := env.mgr.GetJob(context.Background(), res.JobID)
	if err != nil {
		t.Fatalf("GetJob: %v", err)
	}
	if view.RetryAttempt != 1 || view.RetryAfter != 7 {
		t.Fatalf("job retry fields = %+v, want attempt1 after7", view)
	}
}
