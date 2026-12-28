package generation

import (
	"context"
	"encoding/json"
	"errors"
)

// Load is how much generation work a space has.
type Load struct {
	Running int `json:"running"` // jobs, and calls outside of jobs
	Waiting int `json:"waiting"`
}

// Load counts running and queued work.
func (m *Manager) Load() Load {
	m.mu.Lock()
	defer m.mu.Unlock()
	load := Load{Running: m.auxCount, Waiting: len(m.queuedLocked())}
	for _, j := range m.jobs {
		if j.state == stateRunning {
			load.Running++
		}
	}
	return load
}

func (m *Manager) queuedLocked() []*actionRecord {
	var out []*actionRecord
	for _, rec := range m.actions {
		if rec.State == stateQueued && !rec.IsCancel {
			out = append(out, rec)
		}
	}
	return out
}

// StopAll cancels everything queued, then everything running, the way the
// owner's own cancel does. Written text stays.
func (m *Manager) StopAll(ctx context.Context) error {
	m.mu.Lock()
	queued := m.queuedLocked()
	targets := make([]SubmitRequest, len(queued))
	for i, rec := range queued {
		targets[i] = SubmitRequest{Owner: rec.Owner, Type: "cancel", IdempotencyKey: "stop-" + rec.ID,
			Payload: json.RawMessage(`{"action_id":"` + rec.ID + `"}`)}
	}
	m.mu.Unlock()
	var errs []error
	for _, req := range targets {
		if _, err := m.Submit(ctx, req); err != nil {
			errs = append(errs, err)
		}
	}
	m.mu.Lock()
	var cancels []context.CancelFunc
	for _, j := range m.jobs {
		if j.state == stateRunning {
			m.cancelApplied[j.actionIDValue] = true
			cancels = append(cancels, j.cancel)
		}
	}
	m.mu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
	return errors.Join(errs...)
}
