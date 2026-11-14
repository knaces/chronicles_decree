// Job stream events: per-chat replay buffer and live subscribers.
package chat

import (
	"chronicles-decree/server/src/storage"
)

// JobSnapshot reconstructs a job's stream state after reconnect.
type JobSnapshot struct {
	Job     JobView          `json:"job"`
	Buffers map[int64]string `json:"buffers,omitempty"`
}

// JobEvent is one stream event, replayable per chat.
type JobEvent struct {
	ID           int64             `json:"-"`
	JobID        string            `json:"job_id"`
	Name         string            `json:"event"`
	Member       int64             `json:"member,omitempty"`
	Text         string            `json:"text,omitempty"`
	Turn         *storage.ChatTurn `json:"turn,omitempty"`
	Swipe        *SwipeInfo        `json:"swipe,omitempty"`
	Err          string            `json:"error,omitempty"`
	Job          *JobView          `json:"job,omitempty"`
	Snapshot     *JobSnapshot      `json:"snapshot,omitempty"`
	Image        *ImageView        `json:"image,omitempty"`
	RetryAfter   int64             `json:"retry_after,omitempty"`
	Attempt      int               `json:"attempt,omitempty"`
	MaxAttempts  int               `json:"max_attempts,omitempty"`
	NetworkIssue bool              `json:"network_issue,omitempty"`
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

// ReplayJobEvents returns buffered job events for the legacy replay route.
func (m *Manager) ReplayJobEvents(chatID, after int64) []JobEvent {
	return m.jobs.Replay(chatID, after)
}

// StartReply enqueues a user reply job.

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
		snapshot = &JobSnapshot{Job: jm.viewLocked(job), Buffers: buf}
	}
	jm.mu.Unlock()
	if snapshot != nil {
		history = nil
	}
	return history, snapshot, ch, cancel
}

// Replay returns buffered events for the legacy chat replay endpoint.
func (jm *JobManager) Replay(chatID, after int64) []JobEvent {
	jm.evMu.Lock()
	defer jm.evMu.Unlock()
	log := jm.logs[chatID]
	if log == nil {
		return nil
	}
	out := make([]JobEvent, 0)
	for _, ev := range log.events {
		if ev.ID > after {
			out = append(out, ev)
		}
	}
	return out
}
