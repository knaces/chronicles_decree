// Job stream events: per-chat replay buffer and live subscribers.
package chat

import (
	"chronicles-decree/server/src/storage"
)

// JobSnapshot reconstructs a job's stream state after reconnect.
type JobSnapshot struct {
	Job       JobView          `json:"job"`
	Buffers   map[int64]string `json:"buffers,omitempty"`
	Reasoning map[int64]string `json:"reasoning,omitempty"`
}

// JobEvent is one stream event, replayable per chat.
type JobEvent struct {
	ID     int64  `json:"-"`
	JobID  string `json:"job_id"`
	Name   string `json:"event"`
	Member int64  `json:"member,omitempty"`
	Text   string `json:"text,omitempty"`
	// Chars is the retract count (trim this many runes from the stream
	// buffer) for retract/party_retract events.
	Chars int               `json:"chars,omitempty"`
	Turn  *storage.ChatTurn `json:"turn,omitempty"`
	Swipe *SwipeInfo        `json:"swipe,omitempty"`
	Err   string            `json:"error,omitempty"`
	// Chat sync identity (Phase 1B): turn id (DB id or TMP), slot, target,
	// candidate, per-candidate stream sequence, and final-text marker.
	TurnID      string `json:"turn_id,omitempty"`
	TmpID       string `json:"tmp_id,omitempty"`
	Slot        string `json:"slot,omitempty"`
	TargetID    int64  `json:"target_id,omitempty"`
	CandidateID string `json:"candidate_id,omitempty"`
	StreamSeq   int64  `json:"stream_seq,omitempty"`
	Final       bool   `json:"final,omitempty"`
	// Code is the stable machine code for Err (see apperr.Code).
	Code         string       `json:"code,omitempty"`
	Job          *JobView     `json:"job,omitempty"`
	Snapshot     *JobSnapshot `json:"snapshot,omitempty"`
	Image        *ImageView   `json:"image,omitempty"`
	RetryAfter   int64        `json:"retry_after,omitempty"`
	Attempt      int          `json:"attempt,omitempty"`
	MaxAttempts  int          `json:"max_attempts,omitempty"`
	NetworkIssue bool         `json:"network_issue,omitempty"`
}

type jobLog struct {
	nextID  int64
	firstID int64
	events  []JobEvent
}

// SubscribeJob returns replay history, a snapshot if needed, and a live
// channel for one job.
func (m *Manager) SubscribeJob(chatID int64, jobID string, after int64) ([]JobEvent, *JobSnapshot, <-chan JobEvent, func()) {
	return m.jobs.Subscribe(chatID, jobID, after)
}

// --- Events ---

func (jm *JobManager) publish(job *Job, name string, fill func(*JobEvent)) {
	ev := JobEvent{JobID: job.ID, Name: name}
	if fill != nil {
		fill(&ev)
	}
	jm.evMu.Lock()
	log := jm.logs[job.ChatID]
	if log == nil {
		log = &jobLog{}
		jm.logs[job.ChatID] = log
	}
	if log.nextID == 0 {
		log.firstID = 1
	}
	log.nextID++
	ev.ID = log.nextID
	log.events = append(log.events, ev)
	if len(log.events) > jobEventLimit {
		cut := len(log.events) - jobEventLimit
		log.events = append([]JobEvent(nil), log.events[cut:]...)
		log.firstID = log.events[0].ID
	}
	for ch := range jm.subs[job.ChatID] {
		select {
		case ch <- ev:
		default:
			delete(jm.subs[job.ChatID], ch)
			close(ch)
		}
	}
	jm.evMu.Unlock()
}

// Subscribe returns replay history, an optional snapshot, and a live
// channel. The returned cancel function must be called by the handler.
func (jm *JobManager) Subscribe(chatID int64, jobID string, after int64) ([]JobEvent, *JobSnapshot, <-chan JobEvent, func()) {
	jm.evMu.Lock()
	defer jm.evMu.Unlock()
	log := jm.logs[chatID]
	if log == nil {
		log = &jobLog{}
		jm.logs[chatID] = log
	}
	ch := make(chan JobEvent, 256)
	if jm.subs[chatID] == nil {
		jm.subs[chatID] = map[chan JobEvent]struct{}{}
	}
	jm.subs[chatID][ch] = struct{}{}
	cancel := func() {
		jm.evMu.Lock()
		if set := jm.subs[chatID]; set != nil {
			if _, ok := set[ch]; ok {
				delete(set, ch)
				close(ch)
			}
		}
		jm.evMu.Unlock()
	}
	var history []JobEvent
	for _, ev := range log.events {
		if ev.JobID == jobID && ev.ID > after {
			history = append(history, ev)
		}
	}
	var snapshot *JobSnapshot
	jm.mu.Lock()
	job := jm.jobs[jobID]
	if job != nil && (after < log.firstID-1 || (after == 0 && len(log.events) >= jobEventLimit)) {
		buf := map[int64]string{}
		for k, v := range job.buffers {
			buf[k] = v
		}
		thinking := map[int64]string{}
		for k, v := range job.reasoning {
			thinking[k] = v
		}
		var reasons map[int64]string
		if len(thinking) > 0 {
			reasons = thinking
		}
		snapshot = &JobSnapshot{Job: jm.viewLocked(job), Buffers: buf, Reasoning: reasons}
	}
	jm.mu.Unlock()
	if snapshot != nil {
		history = nil
	}
	return history, snapshot, ch, cancel
}
