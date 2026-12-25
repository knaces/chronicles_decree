package generation

// capacity.go owns the shared concurrency limits: the connection/pool headroom
// check behind every admission, and the slots of the calls one running job
// makes on other connections or side by side.

import (
	"cmp"
	"context"
	"errors"
	"io"
	"net/http"
	"time"

	"chronicles-decree/server/internal/api"
)

// notifyCapacityLocked wakes calls waiting for a slot. Caller holds m.mu.
func (m *Manager) notifyCapacityLocked() {
	close(m.capacityWait)
	m.capacityWait = make(chan struct{})
}

// callLimitLocked checks one more call against the user's API and connection
// caps and the adaptive limit of its pool, each compared with the calls that
// limit already holds; it names the limit that refuses the call. Caller holds
// m.mu.
func (m *Manager) callLimitLocked(hint AdmissionHint, settings ProfileSettings, now int64, apiCalls, connCalls, poolCalls int) (pool *poolState, busy string) {
	if settings.Adaptive.Enabled && hint.PoolKey != "" {
		pool = m.ensurePoolLocked(hint.PoolKey, settings, now)
		tickPoolLocked(pool, settings, now)
		if poolCalls >= pool.limit {
			return pool, "no provider pool headroom"
		}
	}
	if hint.APIID != "" && capReached(apiCalls, hint.APIMaxConcurrency) {
		return pool, "no api headroom"
	}
	if hint.ConnBucket != "" && (capReached(connCalls, hint.MaxConcurrency) || capReached(connCalls, settings.ConnectionSlots)) {
		return pool, "no connection slot headroom"
	}
	return pool, ""
}

// connectionHeadroomLocked checks one more call against the current occupancy
// and the pool cooldown; busy names the limit that refuses it. Caller holds
// m.mu.
func (m *Manager) connectionHeadroomLocked(rm runningMetrics, hint AdmissionHint, settings ProfileSettings, now int64) (pool *poolState, busy string) {
	active := 0
	if p := m.pools[hint.PoolKey]; p != nil {
		active = p.active
	}
	pool, busy = m.callLimitLocked(hint, settings, now, rm.apiCounts[hint.APIID], rm.connCounts[hint.ConnBucket], active)
	if pool != nil && pool.cooldownUntil > now {
		busy = "provider pool is cooling down: no headroom"
	}
	if busy != "" {
		return nil, busy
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
	apis := map[string]int{}
	conns := map[string]int{}
	pools := map[string]int{}
	for _, hint := range hints {
		if capReached(fit, settings.APISlots) {
			break
		}
		if _, busy := m.callLimitLocked(hint, settings, now, apis[hint.APIID], conns[hint.ConnBucket], pools[hint.PoolKey]); busy != "" {
			continue
		}
		apis[hint.APIID]++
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
		release, wait, delay := m.tryCallSlot(j, hint, settings)
		if release != nil {
			return release, nil
		}
		var timer <-chan time.Time
		if delay > 0 {
			timer = time.After(delay)
		}
		select {
		case <-ctx.Done():
		case <-wait:
		case <-timer:
		}
	}
}

// tryCallSlot takes a slot or returns the channel that signals released
// capacity and the time until the pool itself may allow more. opMu keeps the scheduler from
// admitting a job between this check and its occupancy.
func (m *Manager) tryCallSlot(j *job, hint AdmissionHint, settings ProfileSettings) (release func(), wait <-chan struct{}, delay time.Duration) {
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
	return nil, m.capacityWait, poolDelayLocked(m.pools[hint.PoolKey], settings, now)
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
		j.connBucket, j.apiID, j.poolKey = "", "", ""
		m.poolReleaseLocked(oldPool, settings, now, false)
		m.notifyCapacityLocked()
		m.wake()
	}
	if _, busy := m.connectionHeadroomLocked(m.runningMetricsLocked(), hint, settings, now); busy != "" {
		return false
	}
	j.connBucket, j.apiID, j.poolKey = hint.ConnBucket, hint.APIID, hint.PoolKey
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

// ProviderCall makes one provider call whose result arrives whole (an image, a
// non-streamed text) under the same pool limits, retries and throttled events
// as a streamed one. call runs once per attempt. Such a call may already be
// billed when it fails, so only an outright provider refusal is tried again.
func (h *JobHandle) ProviderCall(ctx context.Context, identityKey string, call func(ctx context.Context) error) error {
	j := h.ref()
	if j == nil || j.m == nil {
		return call(ctx)
	}
	settings, err := j.m.currentProfileSettings(ctx)
	if err != nil {
		return err
	}
	var final error
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:     ctx,
		IdentityKey: identityKey,
		Adaptive:    settings.Adaptive,
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			err := call(ctx)
			if err != nil && !refused(err) {
				final = err
				return nil, errNotRetried
			}
			return wholeResult{}, err
		},
		OnThrottled:  j.emitThrottled,
		Enter:        j.m.EnterPool,
		NoteThrottle: j.m.NoteThrottle,
		NoteSuccess:  j.m.NoteSuccess,
	})
	if out.Canceled {
		return cmp.Or(ctx.Err(), context.Canceled)
	}
	return cmp.Or(final, out.Err)
}

// errNotRetried stops the retry loop; ProviderCall returns the real failure.
var errNotRetried = errors.New("provider call not retried")

// refused reports a provider answer that did no work: rate limited, unavailable
// or overloaded.
func refused(err error) bool {
	var ue *api.UpstreamError
	if !errors.As(err, &ue) {
		return false
	}
	return ue.Status == http.StatusTooManyRequests || ue.Status == http.StatusServiceUnavailable || ue.Status == 529
}

// wholeResult is the stream of a call that already returned everything.
type wholeResult struct{}

func (wholeResult) Next(context.Context) (api.StreamEvent, error) { return api.StreamEvent{}, io.EOF }
func (wholeResult) Close() error                                  { return nil }
func (wholeResult) Meta() StreamMeta                              { return StreamMeta{} }
