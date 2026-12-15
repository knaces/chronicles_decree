package chat

import (
	"context"
	"sort"
	"time"

	"chronicles-decree/server/src/apperr"
)

// view returns a consistent snapshot. It takes the manager lock, so it
// is safe to call from event publishers after a job transition.
func (jm *JobManager) view(job *Job) JobView {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	return jm.viewLocked(job)
}

func (jm *JobManager) viewLocked(job *Job) JobView {
	v := JobView{
		ID: job.ID, ChatID: job.ChatID, Member: job.Member, TurnID: job.TurnID,
		ImageID: job.ImageID,
		Kind:    job.Kind, Operation: job.Operation, State: job.State,
		Phase: job.Phase, Priority: job.Priority, QueuePos: job.QueuePos,
		Prompt: job.Prompt, Attempt: job.Attempt, MaxAttempts: jm.genCfgLocked().MaxAttempts,
		CreatedAt: job.CreatedAt.Unix(), StartedAt: unix(job.StartedAt), FinishedAt: unix(job.FinishedAt),
	}
	if job.Err != nil {
		v.Error = job.Err.Error()
		v.Code = apperr.Code(job.Err)
	}
	if job.pool != (PoolKey{}) {
		if pool := jm.pools[job.pool]; pool != nil {
			now := jm.now()
			if now.Before(pool.AdmissionCooldownUntil) {
				v.RetryAfter = int64(pool.AdmissionCooldownUntil.Sub(now).Seconds())
			}
			v.NetworkIssue = pool.NetworkIssue
		}
	}
	return v
}

func unix(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.Unix()
}

// WaitJob blocks until one job finishes (or ctx ends) and returns its final
// view. Entity-gallery routes enqueue and wait so the generation still runs on
// the shared queue; the request waits only for its own result.
func (m *Manager) WaitJob(ctx context.Context, jobID string) (JobView, error) {
	return m.jobs.wait(ctx, jobID)
}

func (jm *JobManager) wait(ctx context.Context, jobID string) (JobView, error) {
	jm.mu.Lock()
	job := jm.jobs[jobID]
	jm.mu.Unlock()
	if job == nil {
		return JobView{}, ErrJobNotFound
	}
	select {
	case <-job.done:
	case <-ctx.Done():
		return JobView{}, ctx.Err()
	}
	jm.mu.Lock()
	defer jm.mu.Unlock()
	return jm.viewLocked(job), nil
}

// ListJobs returns jobs for a chat, active first then newest.
func (m *Manager) ListJobs(chatID int64, activeOnly bool) []JobView {
	return m.jobs.list(chatID, activeOnly)
}

// HasActiveJobs reports queued/running work for the whole profile (idle
// profile close must not cut a generation short).
func (m *Manager) HasActiveJobs() bool {
	m.jobs.mu.Lock()
	defer m.jobs.mu.Unlock()
	for _, job := range m.jobs.jobs {
		if job.State == JobQueued || job.State == JobRunning {
			return true
		}
	}
	return false
}

func (jm *JobManager) list(chatID int64, activeOnly bool) []JobView {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	jobs := append([]*Job(nil), jm.byChat[chatID]...)
	// assign queue positions from the current pending order
	pos := 0
	for _, job := range jm.pending {
		if job.ChatID == chatID {
			pos++
			job.QueuePos = pos
		}
	}
	out := make([]JobView, 0, len(jobs))
	for _, job := range jobs {
		if activeOnly && (job.State == JobDone || job.State == JobError || job.State == JobCancelled) {
			continue
		}
		out = append(out, jm.viewLocked(job))
	}
	sort.SliceStable(out, func(i, j int) bool {
		ai := out[i].State == JobQueued || out[i].State == JobRunning
		aj := out[j].State == JobQueued || out[j].State == JobRunning
		if ai != aj {
			return ai
		}
		return out[i].CreatedAt > out[j].CreatedAt
	})
	return out
}

// GetJob returns one job view.
func (m *Manager) GetJob(chatID int64, jobID string) (JobView, bool) {
	return m.jobs.get(chatID, jobID)
}

// GetJobByID returns one job view without requiring a chat ID. Entity jobs
// use ChatID 0 and are read through the generic job route.
func (m *Manager) GetJobByID(jobID string) (JobView, bool) {
	m.jobs.mu.Lock()
	defer m.jobs.mu.Unlock()
	job := m.jobs.jobs[jobID]
	if job == nil {
		return JobView{}, false
	}
	return m.jobs.viewLocked(job), true
}

func (jm *JobManager) get(chatID int64, jobID string) (JobView, bool) {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	job := jm.jobs[jobID]
	if job == nil || job.ChatID != chatID {
		return JobView{}, false
	}
	return jm.viewLocked(job), true
}

// CancelJob cancels one queued or running job.
func (m *Manager) CancelJob(chatID int64, jobID string) bool {
	return m.jobs.cancelJob(chatID, jobID)
}

func (jm *JobManager) cancelJob(chatID int64, jobID string) bool {
	jm.mu.Lock()
	job := jm.jobs[jobID]
	if job == nil || job.ChatID != chatID {
		jm.mu.Unlock()
		return false
	}
	if job.State == JobDone || job.State == JobError || job.State == JobCancelled {
		jm.mu.Unlock()
		return false
	}
	wasQueued := job.State == JobQueued
	if wasQueued {
		if runner := jm.runners[job.Kind]; runner.cancelled != nil {
			runner.cancelled(job)
		}
		job.State = JobCancelled
		job.Phase = "cancelled"
		job.FinishedAt = jm.now()
		job.buffers = nil
		job.reasoning = nil
		jm.releaseLocked(job)
		jm.pruneChatLocked(chatID)
	} else {
		job.Phase = "cancelling"
	}
	jm.mu.Unlock()
	if wasQueued {
		jm.publish(job, "cancelled", nil)
		jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
		close(job.done)
		jm.signal()
		return true
	}
	if job.cancel != nil {
		job.cancel()
	}
	return true
}

// ClearQueued cancels every queued job for a chat.
func (m *Manager) ClearQueued(chatID int64) int {
	return m.jobs.clearQueued(chatID)
}

func (jm *JobManager) clearQueued(chatID int64) int {
	jm.mu.Lock()
	var ids []string
	for _, job := range jm.jobs {
		if job.ChatID == chatID && job.State == JobQueued {
			ids = append(ids, job.ID)
		}
	}
	jm.mu.Unlock()
	n := 0
	for _, id := range ids {
		if jm.cancelJob(chatID, id) {
			n++
		}
	}
	return n
}

// CancelActive cancels every running job for a chat.
func (m *Manager) CancelActive(chatID int64) int {
	return m.jobs.cancelActive(chatID)
}

func (jm *JobManager) cancelActive(chatID int64) int {
	jm.mu.Lock()
	var ids []string
	for _, job := range jm.jobs {
		if job.ChatID == chatID && job.State == JobRunning {
			ids = append(ids, job.ID)
		}
	}
	jm.mu.Unlock()
	n := 0
	for _, id := range ids {
		if jm.cancelJob(chatID, id) {
			n++
		}
	}
	return n
}

// CancelChat cancels all active/queued work for a chat and waits.
func (m *Manager) CancelChat(ctx context.Context, chatID int64) {
	m.jobs.cancelChat(ctx, chatID)
}

func (jm *JobManager) cancelChat(ctx context.Context, chatID int64) {
	jm.mu.Lock()
	var jobs []*Job
	for _, job := range jm.jobs {
		if job.ChatID == chatID && (job.State == JobQueued || job.State == JobRunning) {
			jobs = append(jobs, job)
		}
	}
	jm.mu.Unlock()
	for _, job := range jobs {
		jm.cancelJob(chatID, job.ID)
	}
	for _, job := range jobs {
		select {
		case <-job.done:
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
			return
		}
	}
}
