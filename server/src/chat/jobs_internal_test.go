package chat

import (
	"context"
	"fmt"
	"testing"
	"time"
)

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
