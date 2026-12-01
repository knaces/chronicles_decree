package chat

import (
	"context"
	"errors"
	"sort"
	"time"

	"chronicles-decree/server/src/apperr"
)

// --- Queue / scheduling ---

func (jm *JobManager) signal() {
	select {
	case jm.wake <- struct{}{}:
	default:
	}
}

func (jm *JobManager) reconcile() {
	jm.mu.Lock()
	if len(jm.pending) == 0 {
		jm.mu.Unlock()
		return
	}
	sort.SliceStable(jm.pending, func(i, j int) bool {
		a, b := jm.pending[i], jm.pending[j]
		if a.Priority != b.Priority {
			return a.Priority > b.Priority
		}
		if !a.CreatedAt.Equal(b.CreatedAt) {
			return a.CreatedAt.Before(b.CreatedAt)
		}
		return a.ID < b.ID
	})
	var start []*Job
	now := jm.now()
	for _, job := range jm.pending {
		if job.State != JobQueued || !jm.canStartLocked(job, now) {
			continue
		}
		jm.startLocked(job, now)
		start = append(start, job)
	}
	if len(start) > 0 {
		remaining := jm.pending[:0]
		for _, job := range jm.pending {
			if job.State == JobQueued {
				remaining = append(remaining, job)
			}
		}
		jm.pending = remaining
	}
	jm.mu.Unlock()
	for _, job := range start {
		go jm.run(job)
	}
}

func (jm *JobManager) canStartLocked(job *Job, now time.Time) bool {
	if jm.targets[job.target] != "" {
		return false
	}
	if jm.apiActive[job.apiID] >= job.apiCap {
		return false
	}
	if jm.connActive[job.connID] >= job.connCap {
		return false
	}
	pool := jm.pools[job.pool]
	if pool == nil {
		return false
	}
	cfg := jm.genCfgLocked()
	if !cfg.AdaptiveEnabled {
		return true
	}
	if pool.Active >= pool.Memory {
		return false
	}
	if now.Before(pool.AdmissionCooldownUntil) {
		return false
	}
	return true
}

func (jm *JobManager) startLocked(job *Job, now time.Time) {
	job.State = JobRunning
	job.Phase = "starting"
	job.StartedAt = now
	job.held = true
	job.callHeld = true
	job.heldPool = job.pool
	job.heldAPI = job.apiID
	job.heldConn = job.connID
	jm.targets[job.target] = job.ID
	jm.apiActive[job.apiID]++
	jm.connActive[job.connID]++
	jm.poolLocked(job.pool).Active++
	jm.poolLocked(job.pool).LastActivity = now
}

// --- Running / events ---

func (jm *JobManager) run(job *Job) {
	jobCtx := context.WithValue(job.ctx, jobContextKey{}, job)
	runner, ok := jm.runners[job.Kind]
	if !ok {
		runner = jm.runners[JobKindReply]
	}
	var err error
	if runner.run != nil {
		err = runner.run(jobCtx, job)
	}
	jm.finish(job, err)
}

// trimTrailingRunes removes the last chars runes from one stream buffer (a
// retract event). Counts are rune-based so multi-byte text is never split.
func trimTrailingRunes(text string, chars int) string {
	if chars <= 0 {
		return text
	}
	runes := []rune(text)
	if chars >= len(runes) {
		return ""
	}
	return string(runes[:len(runes)-chars])
}

func (jm *JobManager) emitReply(job *Job, ev ReplyEvent) {
	jm.mu.Lock()
	switch ev.Kind {
	case ReplyEventStart:
		job.Phase = "streaming"
	case ReplyEventDelta:
		job.buffers[ev.Member] += ev.Text
	case ReplyEventReasoning:
		job.reasoning[ev.Member] += ev.Text
	case ReplyEventDone:
		job.buffers[ev.Member] = ev.Text
		job.swipe = ev.Swipe
	case ReplyEventPartyStart:
		job.Phase = "party"
	case ReplyEventPartyDelta:
		job.buffers[ev.Member] += ev.Text
	case ReplyEventRetract, ReplyEventPartyRetract:
		job.buffers[ev.Member] = trimTrailingRunes(job.buffers[ev.Member], ev.Chars)
	case ReplyEventPartyReasoning:
		job.reasoning[ev.Member] += ev.Text
	case ReplyEventPartyDone:
		job.buffers[ev.Member] = ev.Text
		if ev.Member == StreamUniverseReaction {
			job.Phase = "universe"
		}
	case ReplyEventError:
		if ev.Err != nil {
			job.Err = ev.Err
		}
	}
	jm.mu.Unlock()

	meta := func(e *JobEvent) {
		e.TurnID = ev.TurnID
		e.TmpID = ev.TmpID
		e.Slot = ev.Slot
		e.TargetID = ev.TargetID
		e.CandidateID = ev.CandidateID
		e.StreamSeq = ev.StreamSeq
		e.Final = ev.Final
	}
	switch ev.Kind {
	case ReplyEventStart:
		jm.publish(job, "start", func(e *JobEvent) { meta(e); e.Member = ev.Member })
	case ReplyEventDelta:
		jm.publish(job, "delta", func(e *JobEvent) { meta(e); e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventReasoning:
		jm.publish(job, "reasoning", func(e *JobEvent) { meta(e); e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventDone:
		jm.publish(job, "done", func(e *JobEvent) {
			meta(e)
			e.Member = ev.Member
			e.Text = ev.Text
			e.Turn = ev.Turn
			e.Swipe = ev.Swipe
		})
	case ReplyEventPartyStart:
		jm.publish(job, "party_start", func(e *JobEvent) { meta(e); e.Member = ev.Member })
	case ReplyEventPartyDelta:
		jm.publish(job, "party_delta", func(e *JobEvent) { meta(e); e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventRetract:
		jm.publish(job, "retract", func(e *JobEvent) { meta(e); e.Member = ev.Member; e.Chars = ev.Chars })
	case ReplyEventPartyRetract:
		jm.publish(job, "party_retract", func(e *JobEvent) { meta(e); e.Member = ev.Member; e.Chars = ev.Chars })
	case ReplyEventPartyReasoning:
		jm.publish(job, "party_reasoning", func(e *JobEvent) { meta(e); e.Member = ev.Member; e.Text = ev.Text })
	case ReplyEventPartyDone:
		jm.publish(job, "party_done", func(e *JobEvent) {
			meta(e)
			e.Member = ev.Member
			e.Text = ev.Text
			e.Turn = ev.Turn
		})
	case ReplyEventPartyError:
		jm.publish(job, "party_error", func(e *JobEvent) {
			meta(e)
			e.Member = ev.Member
			if ev.Err != nil {
				e.Err = ev.Err.Error()
				e.Code = apperr.Code(ev.Err)
			}
		})
	}
}

func (jm *JobManager) finish(job *Job, err error) {
	jm.mu.Lock()
	if job.State == JobDone || job.State == JobError || job.State == JobCancelled {
		jm.mu.Unlock()
		return
	}
	jm.releaseLocked(job)
	now := jm.now()
	job.FinishedAt = now
	if errors.Is(err, context.Canceled) || errors.Is(job.ctx.Err(), context.Canceled) {
		job.State = JobCancelled
		job.Phase = "cancelled"
		if runner := jm.runners[job.Kind]; runner.cancelled != nil {
			runner.cancelled(job)
		}
		job.buffers = nil
		job.reasoning = nil
		jm.pruneChatLocked(job.ChatID)
		jm.mu.Unlock()
		jm.publish(job, "cancelled", nil)
		jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
		close(job.done)
		jm.signal()
		return
	}
	if err != nil {
		job.State = JobError
		job.Phase = "error"
		job.Err = err
		if runner := jm.runners[job.Kind]; runner.failed != nil {
			runner.failed(job, err)
		}
		job.buffers = nil
		job.reasoning = nil
		jm.pruneChatLocked(job.ChatID)
		jm.mu.Unlock()
		jm.publish(job, "error", func(e *JobEvent) {
			e.Err = err.Error()
			e.Code = apperr.Code(err)
		})
		jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
		close(job.done)
		jm.signal()
		return
	}
	job.State = JobDone
	job.Phase = "done"
	job.buffers = nil
	job.reasoning = nil
	jm.pruneChatLocked(job.ChatID)
	jm.mu.Unlock()
	jm.publish(job, "job_done", func(e *JobEvent) { view := jm.view(job); e.Job = &view })
	close(job.done)
	jm.signal()
}

func (jm *JobManager) releaseLocked(job *Job) {
	if !job.held && !job.callHeld {
		return
	}
	job.held = false
	if jm.targets[job.target] == job.ID {
		delete(jm.targets, job.target)
	}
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

// Close stops the scheduler, cancels active work, and clears job state.
// Safe to call more than once.
func (jm *JobManager) Close(ctx context.Context) {
	jm.stopOnce.Do(func() { close(jm.stop) })
	jm.mu.Lock()
	var active []*Job
	for _, job := range jm.jobs {
		if job.State == JobQueued || job.State == JobRunning {
			active = append(active, job)
		}
	}
	jm.mu.Unlock()
	for _, job := range active {
		jm.cancelJob(job.ChatID, job.ID)
	}
	for _, job := range active {
		select {
		case <-job.done:
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}
	jm.mu.Lock()
	jm.jobs = map[string]*Job{}
	jm.byChat = map[int64][]*Job{}
	jm.pending = nil
	jm.targets = map[targetKey]string{}
	jm.apiActive = map[int64]int{}
	jm.connActive = map[int64]int{}
	jm.requests = map[string]string{}
	jm.requestedAt = map[string]time.Time{}
	jm.mu.Unlock()
	jm.evMu.Lock()
	jm.logs = map[int64]*jobLog{}
	jm.evMu.Unlock()
}
