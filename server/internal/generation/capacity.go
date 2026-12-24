package generation

// capacity.go owns the shared concurrency limits: the connection/pool headroom
// check behind every admission, and the slots of the calls one running job
// makes on other connections or side by side.

import (
	"context"
	"math"
	"time"
)

// notifyCapacityLocked wakes calls waiting for a slot. Caller holds m.mu.
func (m *Manager) notifyCapacityLocked() {
	close(m.capacityWait)
	m.capacityWait = make(chan struct{})
}

// connectionLimitLocked returns how many calls the connection and its adaptive
// pool allow at once; pool is nil when adaptive limits do not apply. Caller
// holds m.mu.
func (m *Manager) connectionLimitLocked(hint AdmissionHint, settings ProfileSettings, now int64) (int, *poolState) {
	limit := math.MaxInt32
	if hint.MaxConcurrency > 0 {
		limit = hint.MaxConcurrency
	}
	if settings.ConnectionSlots > 0 {
		limit = min(limit, settings.ConnectionSlots)
	}
	if !settings.Adaptive.Enabled || hint.PoolKey == "" {
		return limit, nil
	}
	pool := m.ensurePoolLocked(hint.PoolKey, settings, now)
	tickPoolLocked(pool, settings, now)
	return min(limit, clampInt(pool.limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)), pool
}

// connectionHeadroomLocked checks one more call against the connection and
// pool limits; busy names the limit that refuses it. Caller holds m.mu.
func (m *Manager) connectionHeadroomLocked(rm runningMetrics, hint AdmissionHint, settings ProfileSettings, now int64) (pool *poolState, busy string) {
	if hint.ConnBucket == "" && hint.PoolKey == "" {
		return nil, ""
	}
	limit, pool := m.connectionLimitLocked(hint, settings, now)
	if pool != nil {
		if pool.cooldownUntil > now {
			return nil, "provider pool is cooling down: no headroom"
		}
		if pool.active >= limit {
			return nil, "no provider pool headroom"
		}
	}
	if hint.ConnBucket != "" && rm.connCounts[hint.ConnBucket] >= limit {
		return nil, "no connection slot headroom"
	}
	return pool, ""
}

// concurrentCalls returns how many of the calls the limits allow at once,
// ignoring current occupancy.
func (m *Manager) concurrentCalls(ctx context.Context, hints []AdmissionHint) int {
	settings, err := m.currentProfileSettings(ctx)
	if err != nil {
		settings = defaultProfileSettings()
	}
	now := m.nowMs()
	m.mu.Lock()
	defer m.mu.Unlock()
	fit := 0
	conns := map[string]int{}
	pools := map[string]int{}
	for _, hint := range hints {
		if apiSlotsFull(fit, settings) {
			break
		}
		limit, pool := m.connectionLimitLocked(hint, settings, now)
		if (hint.ConnBucket != "" && conns[hint.ConnBucket] >= limit) || (pool != nil && pools[hint.PoolKey] >= limit) {
			continue
		}
		conns[hint.ConnBucket]++
		pools[hint.PoolKey]++
		fit++
	}
	return fit
}

// acquireCallSlot waits until one provider call of a running job fits the
// shared limits. The first call uses the occupancy the job already holds, so a
// job never waits for itself; calls beside it take their own. It fails only
// when ctx ends.
func (m *Manager) acquireCallSlot(ctx context.Context, j *job, hint AdmissionHint) (func(), error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		settings, err := m.currentProfileSettings(ctx)
		if err != nil {
			settings = defaultProfileSettings()
		}
		release, wait, cooldown := m.tryCallSlot(j, hint, settings)
		if release != nil {
			return release, nil
		}
		var timer <-chan time.Time
		if cooldown > 0 {
			timer = time.After(cooldown)
		}
		select {
		case <-ctx.Done():
		case <-wait:
		case <-timer:
		}
	}
}

// tryCallSlot takes a slot or returns the channel that signals released
// capacity and the remaining pool cooldown. opMu keeps the scheduler from
// admitting a job between this check and its occupancy.
func (m *Manager) tryCallSlot(j *job, hint AdmissionHint, settings ProfileSettings) (release func(), wait <-chan struct{}, cooldown time.Duration) {
	m.opMu.Lock()
	defer m.opMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowMs()
	if !j.slotLent {
		if m.moveJobSlotLocked(j, hint, settings, now) {
			j.slotLent = true
			return func() {
				m.mu.Lock()
				defer m.mu.Unlock()
				j.slotLent = false
				m.notifyCapacityLocked()
			}, nil, 0
		}
	} else if lease, err := m.admitAuxiliaryLocked(hint, settings); err == nil {
		return func() { m.releaseAuxiliary(lease) }, nil, 0
	}
	if pool := m.pools[hint.PoolKey]; pool != nil && pool.cooldownUntil > now {
		cooldown = time.Duration(pool.cooldownUntil-now) * time.Millisecond
	}
	return nil, m.capacityWait, cooldown
}

// moveJobSlotLocked points the job's occupancy at the connection of its next
// call. It keeps the API slot but gives up the old connection before waiting
// for the new one, so two jobs cannot block each other. Caller holds m.mu.
func (m *Manager) moveJobSlotLocked(j *job, hint AdmissionHint, settings ProfileSettings, now int64) bool {
	if j.connBucket == hint.ConnBucket && j.poolKey == hint.PoolKey {
		return true
	}
	if j.connBucket != "" || j.poolKey != "" {
		oldPool := j.poolKey
		j.connBucket, j.poolKey = "", ""
		m.poolReleaseLocked(oldPool, settings, now, false)
		m.notifyCapacityLocked()
		m.wake()
	}
	if _, busy := m.connectionHeadroomLocked(m.runningMetricsLocked(), hint, settings, now); busy != "" {
		return false
	}
	j.connBucket, j.poolKey = hint.ConnBucket, hint.PoolKey
	if hint.PoolKey != "" {
		m.ensurePoolLocked(hint.PoolKey, settings, now).active++
	}
	return true
}

// CallOn waits until the job may call a connection other than the one it was
// admitted on, and moves the job's occupancy there. done moves it back, waiting
// for room again, so the job's own limits keep holding.
func (h *JobHandle) CallOn(ctx context.Context, hint AdmissionHint) (done func() error, err error) {
	j := h.ref()
	if j == nil || j.m == nil {
		return func() error { return nil }, nil
	}
	release, err := j.m.acquireCallSlot(ctx, j, hint)
	if err != nil {
		return nil, err
	}
	return func() error {
		release()
		back, err := j.m.acquireCallSlot(ctx, j, j.home)
		if err != nil {
			return err
		}
		back()
		return nil
	}, nil
}
