package chat

import (
	"context"
	"errors"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
)

// --- Call resources and retry ---

// call streams through the managed transport, acquiring per-call
// resources for party/universe calls and retrying transient denials
// before any delta is emitted.
func (jm *JobManager) call(ctx context.Context, gen *generation, msgs []api.Message, member int64, targets []targetKey, onDelta func(api.Delta) error) (string, error) {
	job := jobFromContext(ctx)
	if job == nil {
		return jm.m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	aux := jm.auxFor(gen)
	attempt := 1
	cfg := jm.genConfig(ctx)
	for {
		jm.mu.Lock()
		job.Attempt = attempt
		jm.mu.Unlock()
		held, err := jm.acquireCall(ctx, job, aux, targets)
		if err != nil {
			return "", err
		}
		emitted := false
		wrapped := func(delta api.Delta) error {
			emitted = true
			return onDelta(delta)
		}
		final, callErr := jm.m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, wrapped)
		jm.releaseCall(job, held, aux)
		if callErr == nil {
			jm.reportSuccess(aux.pool)
			return final, nil
		}
		if ctx.Err() != nil || errors.Is(callErr, context.Canceled) {
			return "", ctx.Err()
		}
		class := classifyFailure(callErr)
		if class == failureAuth || class == failureValidation {
			jm.reportTerminal(aux.pool)
			return "", callErr
		}
		retryable := !emitted && attempt < cfg.MaxAttempts
		if class == failureConcurrency {
			jm.reportConcurrencyFailure(aux.pool, callErr)
		} else {
			jm.reportNetworkFailure(aux.pool)
		}
		if !retryable {
			return "", callErr
		}
		wait := jm.retryDelay(cfg, attempt, callErr)
		jm.publish(job, "throttled", func(e *JobEvent) {
			e.Attempt = attempt
			e.MaxAttempts = cfg.MaxAttempts
			e.RetryAfter = int64(wait.Seconds())
			e.NetworkIssue = class == failureNetwork
		})
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(wait):
		}
		attempt++
	}
}

type callHold struct {
	apiID   int64
	connID  int64
	pool    PoolKey
	targets []targetKey
	held    bool
	main    bool
}

func (jm *JobManager) auxFor(gen *generation) resourceAux {
	return jm.jobAux(gen)
}

func (jm *JobManager) acquireCall(ctx context.Context, job *Job, aux resourceAux, targets []targetKey) (callHold, error) {
	jm.mu.Lock()
	// Main call uses the reservation taken at dispatch.
	if job.held && job.callHeld && aux.apiID == job.apiID && aux.connID == job.connID {
		jm.mu.Unlock()
		return callHold{apiID: aux.apiID, connID: aux.connID, pool: aux.pool, held: true, main: true}, nil
	}
	jm.mu.Unlock()

	keys := append([]targetKey(nil), targets...)
	sort.Slice(keys, func(i, j int) bool {
		if keys[i].ChatID != keys[j].ChatID {
			return keys[i].ChatID < keys[j].ChatID
		}
		if keys[i].Member != keys[j].Member {
			return keys[i].Member < keys[j].Member
		}
		return keys[i].Type < keys[j].Type
	})
	for {
		jm.mu.Lock()
		now := jm.now()
		pool := jm.poolLocked(aux.pool)
		cfg := jm.genCfgLocked()
		ok := jm.apiActive[aux.apiID] < aux.apiCap &&
			jm.connActive[aux.connID] < aux.connCap
		if cfg.AdaptiveEnabled {
			ok = ok && pool.Active < pool.Memory && !now.Before(pool.AdmissionCooldownUntil)
		}
		for _, key := range keys {
			if jm.targets[key] != "" {
				ok = false
				break
			}
		}
		if ok {
			jm.apiActive[aux.apiID]++
			jm.connActive[aux.connID]++
			pool.Active++
			pool.LastActivity = now
			for _, key := range keys {
				jm.targets[key] = job.ID
			}
			jm.mu.Unlock()
			return callHold{apiID: aux.apiID, connID: aux.connID, pool: aux.pool, targets: keys, held: true}, nil
		}
		jm.mu.Unlock()
		select {
		case <-ctx.Done():
			return callHold{}, ctx.Err()
		case <-jm.wake:
		case <-time.After(250 * time.Millisecond):
		}
	}
}

func (jm *JobManager) releaseCall(job *Job, hold callHold, aux resourceAux) {
	if !hold.held {
		return
	}
	jm.mu.Lock()
	if hold.main {
		jm.releaseMainCallLocked(job)
		jm.mu.Unlock()
		jm.signal()
		return
	}
	if jm.apiActive[hold.apiID] > 0 {
		jm.apiActive[hold.apiID]--
	}
	if jm.connActive[hold.connID] > 0 {
		jm.connActive[hold.connID]--
	}
	if pool := jm.pools[hold.pool]; pool != nil {
		if pool.Active > 0 {
			pool.Active--
		}
		pool.LastActivity = jm.now()
	}
	for _, key := range hold.targets {
		if jm.targets[key] == job.ID {
			delete(jm.targets, key)
		}
	}
	jm.mu.Unlock()
	jm.signal()
}

// releaseMainCallLocked frees the dispatch reservation's API/connection
// slots but keeps the target lock for the rest of the job.
func (jm *JobManager) releaseMainCallLocked(job *Job) {
	if !job.callHeld {
		return
	}
	job.callHeld = false
	if jm.apiActive[job.apiID] > 0 {
		jm.apiActive[job.apiID]--
	}
	if jm.connActive[job.connID] > 0 {
		jm.connActive[job.connID]--
	}
	if pool := jm.pools[job.heldPool]; pool != nil {
		if pool.Active > 0 {
			pool.Active--
		}
		pool.LastActivity = jm.now()
	}
}

func (jm *JobManager) retryWait(cfg generationConfig, attempt int) time.Duration {
	d := cfg.InitialCooldown
	for i := 1; i < attempt; i++ {
		d *= 2
		if d >= cfg.MaxRetryWait {
			return cfg.MaxRetryWait
		}
	}
	if d > cfg.MaxRetryWait {
		return cfg.MaxRetryWait
	}
	return d
}

// retryDelay is the wait before the next attempt. When adaptive admission is
// off nothing else enforces the provider's pause, so a 429/503 Retry-After
// raises the wait (capped by max_cooldown_secs). With adaptive on the pool's
// admission cooldown already honours it, so the backoff ladder governs.
func (jm *JobManager) retryDelay(cfg generationConfig, attempt int, err error) time.Duration {
	wait := jm.retryWait(cfg, attempt)
	if cfg.AdaptiveEnabled {
		return wait
	}
	var he *api.HTTPError
	if !errors.As(err, &he) || he.RetryAfter <= 0 {
		return wait
	}
	delay := he.RetryAfter
	if cfg.MaxCooldown > 0 && delay > cfg.MaxCooldown {
		delay = cfg.MaxCooldown
	}
	if delay > wait {
		wait = delay
	}
	return wait
}

type failureClass int

const (
	failureUnknown failureClass = iota
	failureConcurrency
	failureNetwork
	failureAuth
	failureValidation
)

func classifyFailure(err error) failureClass {
	// A provider that answered with an in-band error object, a non-SSE body,
	// or an empty reply has decided: retrying the same request cannot change
	// the answer and only delays the user-visible error by the whole backoff
	// ladder. Status-based failures (429/5xx) stay classified below.
	if errors.Is(err, apperr.ErrUpstream) {
		return failureValidation
	}
	var he *api.HTTPError
	if errors.As(err, &he) {
		switch he.StatusCode {
		case 429, 503:
			return failureConcurrency
		case 401:
			return failureAuth
		case 403:
			if strings.Contains(strings.ToLower(he.Body), "quota") ||
				strings.Contains(strings.ToLower(he.Body), "rate limit") {
				return failureConcurrency
			}
			return failureAuth
		case 400, 404, 422:
			return failureValidation
		default:
			if he.StatusCode >= 500 {
				return failureNetwork
			}
		}
	}
	return failureNetwork
}
