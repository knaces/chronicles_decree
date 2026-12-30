package generation

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"sync"

	"chronicles-decree/server/internal/apperr"
)

type fixedEvent struct {
	seq   int64
	event string
	data  []byte
}

// EventStream is one ordered action/job event stream. Next replays retained
// events after cursor, emits snapshot on gap, and returns io.EOF after the
// terminal event or a fixed terminal replay.
type EventStream struct {
	m        *Manager
	owner    Owner
	jobID    string
	actionID string

	mu        sync.Mutex
	cursor    int64
	closed    bool
	fixed     []fixedEvent
	fixedOnly bool
	fixedDone bool

	closeCh   chan struct{}
	closeOnce sync.Once
}

func newFixedStream(m *Manager, fixed []fixedEvent) *EventStream {
	s := &EventStream{m: m, closeCh: make(chan struct{})}
	s.fixed = fixed
	s.fixedOnly = len(fixed) > 0
	s.fixedDone = len(fixed) == 0
	return s
}

// OpenJobStream opens a read-only stream for jobID starting after cursor.
// Unknown or evicted jobs return apperr job_lost.
func (m *Manager) OpenJobStream(ctx context.Context, jobID string, cursor int64) (*EventStream, error) {
	id := strings.TrimSpace(jobID)
	m.mu.Lock()
	m.pruneJobsLocked(m.nowMs())
	j := m.jobs[id]
	if j == nil {
		m.mu.Unlock()
		return nil, apperr.New(apperr.CodeJobLost, "job not found", nil)
	}
	if isTerminalState(j.state) {
		fixed := m.terminalJobFixedLocked(j)
		m.mu.Unlock()
		return newFixedStream(m, fixed), nil
	}
	m.mu.Unlock()
	if cursor < 0 {
		cursor = 0
	}
	return &EventStream{m: m, jobID: id, cursor: cursor, closeCh: make(chan struct{})}, nil
}

// OpenActionStream opens the stream for one durable action. A terminal action
// with no live job yields a snapshot plus synthesized terminal event; a queued
// live action waits until its job starts or the action terminalizes.
func (m *Manager) OpenActionStream(ctx context.Context, owner Owner, actionID string, cursor int64) (*EventStream, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := validateOwnerShape(owner); err != nil {
		return nil, err
	}
	id := strings.TrimSpace(actionID)
	if id == "" {
		return nil, apperr.Validation("invalid action id", "action id is required")
	}
	act, err := m.GetAction(ctx, owner, id)
	if err != nil {
		return nil, err
	}
	if cursor < 0 {
		cursor = 0
	}
	m.mu.Lock()
	m.pruneJobsLocked(m.nowMs())
	j := m.jobsByAction[id]
	if j != nil {
		if isTerminalState(j.state) {
			fixed := m.terminalJobFixedLocked(j)
			m.mu.Unlock()
			return newFixedStream(m, fixed), nil
		}
		jobID := j.id
		m.mu.Unlock()
		return &EventStream{m: m, owner: owner, actionID: id, jobID: jobID, cursor: cursor, closeCh: make(chan struct{})}, nil
	}
	m.mu.Unlock()
	if isTerminalActionState(act.State) {
		return newFixedStream(m, m.synthActionFixed(act)), nil
	}
	if act.State == stateRunning {
		return newFixedStream(m, m.synthLostActionFixed(act)), nil
	}
	return &EventStream{m: m, owner: owner, actionID: id, cursor: cursor, closeCh: make(chan struct{})}, nil
}

func (m *Manager) terminalJobFixedLocked(j *job) []fixedEvent {
	snap := m.buildSnapshotLocked(j)
	snapData, _ := json.Marshal(snap)
	seq := j.terminalSeq
	if seq <= 0 {
		seq = j.lastSeq
	}
	snapSeq := seq
	termSeq := j.terminalSeq
	if termSeq <= 0 {
		termSeq = seq
	}
	termName := j.terminalEvent
	if termName == "" {
		termName = "error"
	}
	return []fixedEvent{
		{seq: snapSeq, event: "snapshot", data: snapData},
		{seq: termSeq, event: termName, data: append([]byte(nil), j.terminalData...)},
	}
}

// outcomeMessageID is the outcome key behind SnapshotPayload.MessageID.
const outcomeMessageID = "message_id"

func outcomeString(outcome map[string]any, key string) string {
	if outcome == nil {
		return ""
	}
	if v, ok := outcome[key].(string); ok {
		return v
	}
	return ""
}

func (m *Manager) synthActionFixed(act Action) []fixedEvent {
	sp := SnapshotPayload{
		JobID:   act.JobID,
		State:   act.State,
		LastSeq: 1,
		Stages:  []StageSnapshot{},
	}
	if len(act.Outcome) > 0 {
		sp.Outcome = cloneMap(act.Outcome)
		sp.MessageID = outcomeString(act.Outcome, outcomeMessageID)
	}
	var (
		termName string
		termData []byte
	)
	switch act.State {
	case stateDone:
		termName = "job_done"
		termData, _ = json.Marshal(JobDonePayload{JobID: act.JobID, Outcome: act.Outcome})
	case stateCancelled:
		termName = "cancelled"
		termData, _ = json.Marshal(CancelledPayload{JobID: act.JobID})
	case stateError:
		code := outcomeString(act.Outcome, "code")
		if code == "" {
			code = string(apperr.CodeInternal)
		}
		msg := outcomeString(act.Outcome, "error")
		if msg == "" {
			if code == string(apperr.CodeJobLost) {
				msg = "job lost"
			} else {
				msg = code
			}
		}
		var details map[string]any
		if d, ok := act.Outcome["details"].(map[string]any); ok && len(d) > 0 {
			details = d
		}
		sp.Code = code
		sp.Error = msg
		termName = "error"
		termData, _ = json.Marshal(ErrorPayload{JobID: act.JobID, Error: msg, Code: code, Details: details})
	default:
		termName = "error"
		sp.Code = string(apperr.CodeJobLost)
		sp.Error = "job lost"
		termData, _ = json.Marshal(ErrorPayload{JobID: act.JobID, Error: "job lost", Code: string(apperr.CodeJobLost)})
	}
	snapData, _ := json.Marshal(sp)
	return []fixedEvent{
		{seq: 1, event: "snapshot", data: snapData},
		{seq: 1, event: termName, data: termData},
	}
}

func (m *Manager) synthLostActionFixed(act Action) []fixedEvent {
	lost := act
	lost.State = stateError
	lost.Outcome = map[string]any{"code": string(apperr.CodeJobLost)}
	return m.synthActionFixed(lost)
}

func (s *EventStream) setCursor(c int64) {
	s.mu.Lock()
	if !s.closed {
		s.cursor = c
	}
	s.mu.Unlock()
}

func (s *EventStream) setJobID(id string) {
	s.mu.Lock()
	if !s.closed {
		s.jobID = id
		s.actionID = ""
	}
	s.mu.Unlock()
}

func (s *EventStream) setFixedOnly(fixed []fixedEvent) {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.fixed = fixed
	s.fixedOnly = len(fixed) > 0
	s.fixedDone = len(fixed) == 0
	s.mu.Unlock()
}

// Close unblocks Next and releases the stream. It is idempotent.
func (s *EventStream) Close() {
	if s == nil {
		return
	}
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()
		close(s.closeCh)
	})
}

// Next returns the next event (seq, event name, JSON data). It blocks until an
// event is available or ctx/Close cancels, and returns io.EOF after the
// terminal event, fixed replay completion, or stream close.
func (s *EventStream) Next(ctx context.Context) (int64, string, []byte, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	for {
		if err := ctx.Err(); err != nil {
			return 0, "", nil, err
		}
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return 0, "", nil, io.EOF
		}
		if len(s.fixed) > 0 {
			ev := s.fixed[0]
			s.fixed = s.fixed[1:]
			if len(s.fixed) == 0 && s.fixedOnly {
				s.fixedDone = true
			}
			s.mu.Unlock()
			return ev.seq, ev.event, append([]byte(nil), ev.data...), nil
		}
		if s.fixedDone {
			s.mu.Unlock()
			return 0, "", nil, io.EOF
		}
		cursor := s.cursor
		jobID := s.jobID
		actionID := s.actionID
		owner := s.owner
		s.mu.Unlock()

		m := s.m
		if jobID != "" {
			m.mu.Lock()
			j := m.jobs[jobID]
			if j == nil {
				m.mu.Unlock()
				return 0, "", nil, io.EOF
			}
			lastSeq := j.lastSeq
			baseSeq := j.nextSeq
			if len(j.events) > 0 {
				baseSeq = j.events[0].seq
			}
			gap := cursor > lastSeq || (len(j.events) > 0 && cursor < baseSeq-1)
			if gap {
				snapSeq, snapData := m.snapshotEventLocked(j)
				var termEvents []fixedEvent
				if isTerminalState(j.state) && j.terminalSeq > 0 {
					termEvents = append(termEvents, fixedEvent{
						seq:   j.terminalSeq,
						event: j.terminalEvent,
						data:  append([]byte(nil), j.terminalData...),
					})
				}
				m.mu.Unlock()
				s.setCursor(snapSeq)
				if len(termEvents) > 0 {
					s.setFixedOnly(termEvents)
				}
				return snapSeq, "snapshot", snapData, nil
			}
			idx := -1
			for i := range j.events {
				if j.events[i].seq > cursor {
					idx = i
					break
				}
			}
			if idx >= 0 {
				ev := j.events[idx]
				m.mu.Unlock()
				s.setCursor(ev.seq)
				return ev.seq, ev.event, append([]byte(nil), ev.data...), nil
			}
			if isTerminalState(j.state) {
				m.mu.Unlock()
				return 0, "", nil, io.EOF
			}
			wait := j.wait
			m.mu.Unlock()
			select {
			case <-wait:
			case <-ctx.Done():
				return 0, "", nil, ctx.Err()
			case <-s.closeCh:
				return 0, "", nil, io.EOF
			case <-m.closeCh:
				return 0, "", nil, io.EOF
			}
			continue
		}

		// Action stream: resolve a live job for actionID or wait for one.
		if actionID != "" {
			m.mu.Lock()
			j := m.jobsByAction[actionID]
			if j != nil {
				if isTerminalState(j.state) {
					fixed := m.terminalJobFixedLocked(j)
					m.mu.Unlock()
					s.setFixedOnly(fixed)
					continue
				}
				jid := j.id
				m.mu.Unlock()
				s.setJobID(jid)
				continue
			}
			if rec, ok := m.actions[actionID]; ok && rec.State == stateQueued {
				wait := m.actionWait
				m.mu.Unlock()
				select {
				case <-wait:
				case <-ctx.Done():
					return 0, "", nil, ctx.Err()
				case <-s.closeCh:
					return 0, "", nil, io.EOF
				case <-m.closeCh:
					return 0, "", nil, io.EOF
				}
				continue
			}
			m.mu.Unlock()
			act, err := m.GetAction(ctx, owner, actionID)
			if err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return 0, "", nil, io.EOF
				}
				return 0, "", nil, err
			}
			if isTerminalActionState(act.State) {
				s.setFixedOnly(m.synthActionFixed(act))
				continue
			}
			if act.State == stateRunning {
				s.setFixedOnly(m.synthLostActionFixed(act))
				continue
			}
			s.setFixedOnly(m.synthLostActionFixed(act))
			continue
		}

		// No job and no action: terminal replay/closed stream.
		return 0, "", nil, io.EOF
	}
}
