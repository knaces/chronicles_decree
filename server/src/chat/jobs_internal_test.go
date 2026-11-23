package chat

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
)

// bareJobManager is the registry-only manager used by forgetChat tests; it
// does not start the scheduler ticker.
func bareJobManager() *JobManager {
	return &JobManager{
		jobs: map[string]*Job{}, byChat: map[int64][]*Job{},
		targets: map[targetKey]string{}, pools: map[PoolKey]*adaptivePool{},
		requests: map[string]string{}, requestedAt: map[string]time.Time{},
		logs: map[int64]*jobLog{}, subs: map[int64]map[chan JobEvent]struct{}{},
		now: time.Now,
	}
}

// TestForgetChatDropsRegistryState pins the one-owner chat release: jobs,
// queue entries, target locks, request dedupe, logs, and subscribers are
// dropped for the chat. Pools are process-wide (learned capacity survives a
// chat close) and are evicted by the idle sweep, not by chat lifetime.
func TestForgetChatDropsRegistryState(t *testing.T) {
	t.Parallel()
	jm := bareJobManager()

	pool1 := PoolKey{APIURL: "one"}
	pool2 := PoolKey{APIURL: "two"}
	done := &Job{ID: "a", ChatID: 1, State: JobDone, pool: pool1}
	failed := &Job{ID: "b", ChatID: 1, State: JobError, heldPool: pool1}
	other := &Job{ID: "c", ChatID: 2, State: JobDone, pool: pool2}
	sub := make(chan JobEvent, 1)

	jm.mu.Lock()
	jm.jobs = map[string]*Job{"a": done, "b": failed, "c": other}
	jm.byChat = map[int64][]*Job{1: {done, failed}, 2: {other}}
	jm.pending = []*Job{done, other, failed}
	jm.targets = map[targetKey]string{
		{ChatID: 1, Type: OpChat}: "a",
		{ChatID: 2, Type: OpChat}: "c",
	}
	jm.requests = map[string]string{"1-req": "a", "2-req": "c"}
	jm.requestedAt = map[string]time.Time{"1-req": time.Now(), "2-req": time.Now()}
	jm.pools = map[PoolKey]*adaptivePool{pool1: {Key: pool1}, pool2: {Key: pool2}}
	jm.evMu.Lock()
	jm.logs = map[int64]*jobLog{1: {nextID: 2, firstID: 1}, 2: {nextID: 2, firstID: 1}}
	jm.subs = map[int64]map[chan JobEvent]struct{}{1: {sub: {}}}
	jm.evMu.Unlock()
	jm.mu.Unlock()

	if !jm.forgetChat(1) {
		t.Fatal("forgetChat refused a terminal chat")
	}

	jm.mu.Lock()
	if jm.jobs["a"] != nil || jm.jobs["b"] != nil || jm.jobs["c"] == nil {
		t.Fatalf("jobs = %+v", jm.jobs)
	}
	if len(jm.byChat[1]) != 0 || len(jm.byChat[2]) != 1 {
		t.Fatalf("byChat = %+v", jm.byChat)
	}
	if len(jm.pending) != 1 || jm.pending[0] != other {
		t.Fatalf("pending = %+v", jm.pending)
	}
	if _, ok := jm.targets[targetKey{ChatID: 1, Type: OpChat}]; ok {
		t.Fatal("chat target lock survived")
	}
	if _, ok := jm.targets[targetKey{ChatID: 2, Type: OpChat}]; !ok {
		t.Fatal("other chat target lock was removed")
	}
	if _, ok := jm.requests["1-req"]; ok {
		t.Fatal("request dedupe for the chat survived")
	}
	if _, ok := jm.requests["2-req"]; !ok {
		t.Fatal("other chat request dedupe was removed")
	}
	if _, ok := jm.pools[pool1]; !ok {
		t.Fatal("pool was dropped by a chat close; learned capacity must survive")
	}
	if _, ok := jm.pools[pool2]; !ok {
		t.Fatal("pool used by another chat was removed")
	}
	jm.mu.Unlock()

	jm.evMu.Lock()
	_, logA := jm.logs[1]
	_, logB := jm.logs[2]
	_, subs := jm.subs[1]
	jm.evMu.Unlock()
	if logA || subs {
		t.Fatal("event log or subscribers survived")
	}
	if !logB {
		t.Fatal("other chat log was removed")
	}
	select {
	case _, ok := <-sub:
		if ok {
			t.Fatal("subscriber channel yielded a value")
		}
	default:
		t.Fatal("subscriber channel was not closed")
	}
}

// TestForgetChatKeepsActiveWork pins that closing a chat cannot discard a
// queued/running job.
func TestForgetChatKeepsActiveWork(t *testing.T) {
	t.Parallel()
	jm := bareJobManager()

	live := &Job{ID: "live", ChatID: 3, State: JobRunning}
	jm.mu.Lock()
	jm.jobs["live"] = live
	jm.byChat[3] = []*Job{live}
	jm.mu.Unlock()

	if jm.forgetChat(3) {
		t.Fatal("forgetChat dropped a running job")
	}
	jm.mu.Lock()
	if jm.jobs["live"] == nil || len(jm.byChat[3]) != 1 {
		jm.mu.Unlock()
		t.Fatal("active job was removed")
	}
	jm.mu.Unlock()
}

// TestJobRetentionPrune pins bounded job memory: active jobs survive,
// only the newest finished views are retained.
func TestJobRetentionPrune(t *testing.T) {
	t.Parallel()
	jm := newJobManager(nil)
	t.Cleanup(func() { jm.Close(context.Background()) })
	jm.maxRetained = 2

	jm.mu.Lock()
	for i := 0; i < 5; i++ {
		job := &Job{
			ID: fmt.Sprintf("job_%d", i), ChatID: 1, State: JobDone,
			done: make(chan struct{}),
		}
		jm.jobs[job.ID] = job
		jm.byChat[1] = append(jm.byChat[1], job)
	}
	active := &Job{
		ID: "job_active", ChatID: 1, State: JobRunning,
		done: make(chan struct{}), cancel: func() {},
	}
	close(active.done)
	jm.jobs[active.ID] = active
	jm.byChat[1] = append(jm.byChat[1], active)

	jm.pruneChatLocked(1)
	retained := jm.byChat[1]
	jm.mu.Unlock()

	if len(retained) != 3 { // 2 finished + 1 active
		t.Fatalf("retained = %d, want 3", len(retained))
	}
	if retained[len(retained)-1] != active {
		t.Fatalf("active job was pruned: %+v", retained)
	}
	ids := map[string]bool{}
	for _, job := range retained {
		ids[job.ID] = true
	}
	if !ids["job_4"] || !ids["job_3"] {
		t.Fatalf("newest finished jobs missing: %+v", ids)
	}
	jm.mu.Lock()
	total := len(jm.jobs)
	jm.mu.Unlock()
	if total != 3 {
		t.Fatalf("jobs map size = %d, want 3", total)
	}
}

// TestJobRunnersRegistered pins the kind → runner seam: every declared
// job kind must have a runner so a new kind cannot silently fall back to
// the reply path.
func TestJobRunnersRegistered(t *testing.T) {
	t.Parallel()
	jm := newJobManager(nil)
	t.Cleanup(func() { jm.Close(context.Background()) })

	for _, kind := range []string{
		JobKindReply, JobKindRegenerate, JobKindRegenerateDraft, JobKindImage,
	} {
		runner, ok := jm.runners[kind]
		if !ok || runner.run == nil {
			t.Fatalf("kind %q has no runner", kind)
		}
	}
	image := jm.runners[JobKindImage]
	if image.cancelled == nil || image.failed == nil {
		t.Fatal("image runner needs terminal hooks for row status")
	}
}

// TestJobRequestTTL pins dedupe-entry expiry.
func TestJobRequestTTL(t *testing.T) {
	t.Parallel()
	jm := newJobManager(nil)
	t.Cleanup(func() { jm.Close(context.Background()) })
	now := time.Now()

	jm.mu.Lock()
	old := &Job{ID: "job_old", ChatID: 1, State: JobDone}
	recent := &Job{ID: "job_new", ChatID: 1, State: JobDone}
	jm.jobs[old.ID] = old
	jm.jobs[recent.ID] = recent
	jm.requests["1:old"] = old.ID
	jm.requests["1:new"] = recent.ID
	jm.requestedAt["1:old"] = now.Add(-2 * jm.requestTTL)
	jm.requestedAt["1:new"] = now
	jm.pruneRequestsLocked(now)
	_, oldOK := jm.requests["1:old"]
	_, newOK := jm.requests["1:new"]
	jm.mu.Unlock()

	if oldOK {
		t.Fatal("expired request id was retained")
	}
	if !newOK {
		t.Fatal("recent request id was pruned")
	}
}

// TestJobManagerClose pins scheduler shutdown, cancellation, and map
// clearing.
func TestJobManagerClose(t *testing.T) {
	t.Parallel()
	jm := newJobManager(nil)
	jm.mu.Lock()
	job := &Job{
		ID: "job_1", ChatID: 1, State: JobQueued,
		done: make(chan struct{}),
	}
	jm.jobs[job.ID] = job
	jm.byChat[1] = []*Job{job}
	jm.pending = []*Job{job}
	jm.mu.Unlock()

	jm.Close(context.Background())

	select {
	case <-jm.stop:
	default:
		t.Fatal("scheduler stop channel was not closed")
	}
	select {
	case <-job.done:
	default:
		t.Fatal("queued job was not cancelled")
	}
	jm.mu.Lock()
	defer jm.mu.Unlock()
	if len(jm.jobs) != 0 || len(jm.byChat) != 0 || len(jm.pending) != 0 {
		t.Fatalf("job state not cleared: jobs=%d byChat=%d pending=%d",
			len(jm.jobs), len(jm.byChat), len(jm.pending))
	}
}

// TestRetryDelayHonorsRetryAfter pins the adaptive-off retry wait: the
// provider's Retry-After raises the backoff ladder (capped by max_cooldown),
// while adaptive mode leaves it to the pool's admission cooldown.
func TestRetryDelayHonorsRetryAfter(t *testing.T) {
	t.Parallel()
	jm := bareJobManager()
	off := defaultGenerationConfig()
	off.AdaptiveEnabled = false
	off.InitialCooldown = 10 * time.Millisecond
	off.MaxRetryWait = 10 * time.Millisecond
	off.MaxCooldown = 2 * time.Second

	throttle := &api.HTTPError{StatusCode: 429, RetryAfter: time.Second}
	if got := jm.retryDelay(off, 1, throttle); got != time.Second {
		t.Fatalf("adaptive-off wait = %v, want the 1s Retry-After", got)
	}
	// A wrapped HTTP error keeps the header, matching classifyFailure.
	if got := jm.retryDelay(off, 1, fmt.Errorf("stream: %w", throttle)); got != time.Second {
		t.Fatalf("wrapped wait = %v, want the 1s Retry-After", got)
	}
	// An absurd header is bounded by max_cooldown.
	huge := &api.HTTPError{StatusCode: 429, RetryAfter: time.Hour}
	if got := jm.retryDelay(off, 1, huge); got != off.MaxCooldown {
		t.Fatalf("capped wait = %v, want %v", got, off.MaxCooldown)
	}
	// No header: the exponential ladder governs.
	if got := jm.retryDelay(off, 1, errors.New("network down")); got != off.InitialCooldown {
		t.Fatalf("ladder wait = %v, want %v", got, off.InitialCooldown)
	}
	// Adaptive on: admission enforces the cooldown, the ladder stays short.
	on := defaultGenerationConfig()
	on.InitialCooldown = 10 * time.Millisecond
	on.MaxRetryWait = 10 * time.Millisecond
	if got := jm.retryDelay(on, 1, throttle); got != on.InitialCooldown {
		t.Fatalf("adaptive-on wait = %v, want %v (admission owns the pause)", got, on.InitialCooldown)
	}
}

// TestClassifyFailureUpstreamIsTerminal pins that a provider which answered
// with an in-band error, a non-SSE body, or an empty reply is not retried:
// retrying cannot change the answer and delays the error by the backoff ladder.
func TestClassifyFailureUpstreamIsTerminal(t *testing.T) {
	err := fmt.Errorf("%w: non-SSE response: no credits left", apperr.ErrUpstream)
	if got := classifyFailure(err); got != failureValidation {
		t.Fatalf("class = %v, want failureValidation (terminal)", got)
	}
}
