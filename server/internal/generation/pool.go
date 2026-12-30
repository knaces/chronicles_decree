package generation

import (
	"cmp"
	"context"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/provider"
)

func defaultProfileSettings() ProfileSettings {
	return normalizeProfileSettings(ProfileSettings{
		APISlots:        0,
		ConnectionSlots: 0,
		MaxGlobalJobs:   32,
		MaxChatJobs:     32,
		Adaptive: AdaptiveSettings{
			Enabled:             true,
			MinConcurrency:      1,
			PoolMax:             0,
			IncrementTimerSecs:  60,
			InitialCooldownSecs: 5,
			MaxCooldownSecs:     60,
			MaxRetryWaitSecs:    60,
			MaxAttempts:         5,
		},
	})
}

// noPoolCeiling stands for pool_max 0: only a provider's refusals limit a pool.
const noPoolCeiling = 1 << 30

func normalizeAdaptiveSettings(a AdaptiveSettings) AdaptiveSettings {
	if a.MinConcurrency <= 0 {
		a.MinConcurrency = 1
	}
	if a.PoolMax <= 0 {
		a.PoolMax = noPoolCeiling
	}
	if a.PoolMax < a.MinConcurrency {
		a.PoolMax = a.MinConcurrency
	}
	if a.IncrementTimerSecs <= 0 {
		a.IncrementTimerSecs = 60
	}
	if a.InitialCooldownSecs < 0 {
		a.InitialCooldownSecs = 5
	}
	if a.MaxCooldownSecs < 0 {
		a.MaxCooldownSecs = 60
	}
	if a.MaxRetryWaitSecs <= 0 {
		a.MaxRetryWaitSecs = 60
	}
	if a.MaxAttempts <= 0 {
		a.MaxAttempts = 5
	}
	return a
}

func normalizeProfileSettings(s ProfileSettings) ProfileSettings {
	s.APISlots = max(s.APISlots, 0)
	s.ConnectionSlots = max(s.ConnectionSlots, 0)
	if s.MaxGlobalJobs <= 0 {
		s.MaxGlobalJobs = 32
	}
	if s.MaxChatJobs <= 0 {
		s.MaxChatJobs = 32
	}
	s.Adaptive = normalizeAdaptiveSettings(s.Adaptive)
	return s
}

// currentProfileSettings returns the effective, normalized scheduling settings.
func (m *Manager) currentProfileSettings(ctx context.Context) (ProfileSettings, error) {
	if m.opts.ProfileSettings == nil {
		return defaultProfileSettings(), nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	s, err := m.opts.ProfileSettings(ctx)
	if err != nil {
		return ProfileSettings{}, err
	}
	return normalizeProfileSettings(s), nil
}

// ProfileSettingsNow returns the effective profile generation settings.
func (m *Manager) ProfileSettingsNow(ctx context.Context) (ProfileSettings, error) {
	return m.currentProfileSettings(ctx)
}

type poolState struct {
	key             string
	limit           int
	active          int // admitted occupancy
	calls           int // calls at the provider now, without those backing off
	cooldownUntil   int64
	currentCooldown int64
	lastIncrement   int64
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func initialCooldownMs(settings ProfileSettings) int64 {
	return int64(settings.Adaptive.InitialCooldownSecs) * 1000
}

func maxCooldownMs(settings ProfileSettings) int64 {
	return int64(settings.Adaptive.MaxCooldownSecs) * 1000
}

func incrementTimerMs(settings ProfileSettings) int64 {
	return int64(settings.Adaptive.IncrementTimerSecs) * 1000
}

// capReached reports whether calls fill an optional user cap; 0 is no cap.
func capReached(calls, limit int) bool {
	return limit > 0 && calls >= limit
}

// poolDelayLocked returns the time until the pool allows more calls by itself:
// the end of its cooldown, else the next raise of a lowered limit. 0 means
// waiting changes nothing. Caller holds m.mu.
func poolDelayLocked(p *poolState, settings ProfileSettings, now int64) time.Duration {
	var ms int64
	switch {
	case p == nil || !settings.Adaptive.Enabled:
	case p.cooldownUntil > now:
		ms = p.cooldownUntil - now
	case p.limit < settings.Adaptive.PoolMax:
		ms = max(p.lastIncrement+incrementTimerMs(settings)-now, 0)
	}
	return time.Duration(ms) * time.Millisecond
}

// ensurePoolLocked returns the pool for key. A new pool starts at pool_max, so
// only the user's own caps apply until the provider throttles. Caller holds
// m.mu.
func (m *Manager) ensurePoolLocked(key string, settings ProfileSettings, now int64) *poolState {
	if p := m.pools[key]; p != nil {
		if settings.Adaptive.Enabled {
			p.limit = clampInt(p.limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)
		}
		return p
	}
	p := &poolState{
		key:             key,
		limit:           settings.Adaptive.PoolMax,
		currentCooldown: initialCooldownMs(settings),
		lastIncrement:   now,
	}
	m.pools[key] = p
	return p
}

// tickPoolLocked raises a lowered limit by one for every increment timer that
// has passed. Caller holds m.mu.
func tickPoolLocked(p *poolState, settings ProfileSettings, now int64) {
	if p == nil || !settings.Adaptive.Enabled {
		return
	}
	p.limit = clampInt(p.limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)
	if p.limit < settings.Adaptive.PoolMax {
		if p.lastIncrement == 0 {
			p.lastIncrement = now
		} else if steps := (now - p.lastIncrement) / incrementTimerMs(settings); steps > 0 {
			p.limit += int(min(steps, int64(settings.Adaptive.PoolMax-p.limit)))
			p.lastIncrement += steps * incrementTimerMs(settings)
		}
	}
}

// applyThrottleLocked records one throttle on identityKey and returns the wait
// duration to use (max of retryAfter and the pool cooldown, capped by
// max_retry_wait_secs). A refusal lowers the pool limit to the other calls
// still at the provider, so a refused burst settles on the number the provider
// took; a call refused on its own says nothing about how many fit, and neither
// does a call that failed for another reason. The first throttle assigns the
// cooldown and doubles the next one up to max_cooldown_secs; throttles arriving
// while the pool is already cooling are the same burst. The whole pool waits at
// least the provider's Retry-After, so a longer one extends the cooldown.
// Caller holds m.mu.
func (m *Manager) applyThrottleLocked(identityKey string, retryAfter time.Duration, refused bool, settings ProfileSettings, now int64) time.Duration {
	retryMs := retryAfter.Milliseconds()
	if retryMs < 0 {
		retryMs = 0
	}
	waitMs := clampWaitMs(retryMs, settings).Milliseconds()
	if identityKey != "" {
		p := m.ensurePoolLocked(identityKey, settings, now)
		if others := cmp.Or(p.calls, p.active) - 1; settings.Adaptive.Enabled && refused && others > 0 {
			p.limit = clampInt(min(p.limit, others), settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)
			p.lastIncrement = now
		}
		if settings.Adaptive.Enabled && p.cooldownUntil > now {
			waitMs = max(waitMs, p.cooldownUntil-now)
			p.cooldownUntil = now + waitMs
		} else if settings.Adaptive.Enabled {
			if p.currentCooldown < 0 {
				p.currentCooldown = 0
			}
			poolWait := p.currentCooldown
			if max := maxCooldownMs(settings); max > 0 && poolWait > max {
				poolWait = max
			}
			next := p.currentCooldown * 2
			if max := maxCooldownMs(settings); max > 0 && next > max {
				next = max
			}
			p.currentCooldown = next
			waitMs = max(waitMs, poolWait)
			p.cooldownUntil = now + waitMs
		}
	}
	return clampWaitMs(waitMs, settings)
}

func clampWaitMs(waitMs int64, settings ProfileSettings) time.Duration {
	if max := int64(settings.Adaptive.MaxRetryWaitSecs) * 1000; max > 0 && waitMs > max {
		waitMs = max
	}
	if waitMs < 0 {
		waitMs = 0
	}
	return time.Duration(waitMs) * time.Millisecond
}

// EnterPool waits until the pool has room for one more call at the provider
// and counts it; leave ends it. Every attempt of a call goes through here, so
// a retry comes back under the limit a refusal lowered instead of on the slot
// it was first admitted with. It fails only when ctx ends.
func (m *Manager) EnterPool(ctx context.Context, identityKey string) (leave func(), err error) {
	if identityKey == "" {
		return func() {}, nil
	}
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		settings, serr := m.currentProfileSettings(ctx)
		if serr != nil {
			settings = defaultProfileSettings()
		}
		now := m.nowMs()
		m.mu.Lock()
		p := m.ensurePoolLocked(identityKey, settings, now)
		tickPoolLocked(p, settings, now)
		if !settings.Adaptive.Enabled || (p.cooldownUntil <= now && p.calls < p.limit) {
			p.calls++
			m.mu.Unlock()
			return func() {
				m.mu.Lock()
				defer m.mu.Unlock()
				p.calls--
				m.notifyCapacityLocked()
			}, nil
		}
		wait := m.capacityWait
		var timer <-chan time.Time
		if delay := poolDelayLocked(p, settings, now); delay > 0 {
			timer = time.After(delay)
		}
		m.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-wait:
		case <-timer:
		}
	}
}

// NoteThrottle applies one provider throttle to the pool identified by
// identityKey and returns the wait duration to use for the retry. Each call is
// one throttle: the cooldown doubles once per burst and decays on success.
// refused tells a provider that turned the call away from a call that failed.
func (m *Manager) NoteThrottle(identityKey string, retryAfter time.Duration, refused bool) time.Duration {
	settings, err := m.currentProfileSettings(context.Background())
	if err != nil {
		settings = defaultProfileSettings()
	}
	now := m.nowMs()
	m.mu.Lock()
	wait := m.applyThrottleLocked(identityKey, retryAfter, refused, settings, now)
	m.mu.Unlock()
	return wait
}

// NoteSuccess resets the adaptive cooldown backoff for identityKey and applies
// the adaptive increment timer.
func (m *Manager) NoteSuccess(identityKey string) {
	if identityKey == "" {
		return
	}
	settings, err := m.currentProfileSettings(context.Background())
	if err != nil {
		settings = defaultProfileSettings()
	}
	now := m.nowMs()
	m.mu.Lock()
	p := m.pools[identityKey]
	if p != nil && settings.Adaptive.Enabled {
		p.currentCooldown = initialCooldownMs(settings)
		tickPoolLocked(p, settings, now)
	}
	m.mu.Unlock()
}

// poolReleaseLocked decrements a pool's active count; on success it also
// decays the cooldown backoff and applies the increment timer. Caller holds
// m.mu.
func (m *Manager) poolReleaseLocked(identityKey string, settings ProfileSettings, now int64, success bool) {
	if identityKey == "" {
		return
	}
	p := m.pools[identityKey]
	if p == nil {
		return
	}
	if p.active > 0 {
		p.active--
	}
	if success && settings.Adaptive.Enabled {
		p.currentCooldown = initialCooldownMs(settings)
		tickPoolLocked(p, settings, now)
	}
	m.notifyCapacityLocked()
}

// AdmissionHint is the resolved connection/pool constraint for one job start.
type AdmissionHint struct {
	ConnBucket        string
	PoolKey           string
	MaxConcurrency    int    // the connection's own cap; 0 is none
	APIID             string // the API whose cap every connection on it shares
	APIMaxConcurrency int
}

// AdmissionHintRequest describes one scheduled job for hint resolution.
type AdmissionHintRequest struct {
	Owner      Owner
	Kind       JobKind
	ActionType string
	Payload    map[string]any
}

func (m *Manager) resolveAdmissionHint(ctx context.Context, rec *actionRecord) AdmissionHint {
	if rec == nil || rec.Kind == "" || rec.IsCancel || m.onlyWrites(ctx, rec) {
		return AdmissionHint{}
	}
	scene := rec.TextAction || rec.Kind == KindDraft || rec.Kind == KindReword // the resolver knows the connection
	if m.opts.AdmissionHint != nil {
		hint, err := m.opts.AdmissionHint(ctx, AdmissionHintRequest{
			Owner:      rec.Owner,
			Kind:       rec.Kind,
			ActionType: rec.Type,
			Payload:    cloneMap(rec.Payload),
		})
		if err == nil && (hint.PoolKey != "" || hint.ConnBucket != "") {
			return hint
		}
		if !scene {
			return AdmissionHint{}
		}
	}
	if !scene || m.opts.ConnectionResolver == nil {
		return AdmissionHint{}
	}
	call := CallScene
	if rec.Kind == KindReword {
		call = CallReword
	}
	resolved, err := m.opts.ConnectionResolver(ctx, ConnectionQuery{
		ChatID:   rec.Owner.ID,
		CallKind: call,
	})
	if err != nil {
		return AdmissionHint{}
	}
	return connectionHint(resolved)
}

// onlyWrites reports whether rec is the user's message in a party chat. No
// model is asked, so neither a full connection nor a resting provider holds it.
func (m *Manager) onlyWrites(ctx context.Context, rec *actionRecord) bool {
	if rec.Type != "send" || m.chat == nil {
		return false
	}
	settings, err := m.chat.GetSettings(ctx, rec.Owner.ID)
	return err == nil && chat.IsPartyChat(settings.Values)
}

// SnapshotHint is the admission constraint of a call on one connection; every
// caller of the queue builds its hint here.
func SnapshotHint(snapshot provider.ConnectionSnapshot) AdmissionHint {
	h := AdmissionHint{
		PoolKey:           snapshot.ProviderIdentityKey,
		MaxConcurrency:    snapshot.MaxConcurrency,
		ConnBucket:        snapshot.ID,
		APIID:             snapshot.APIID,
		APIMaxConcurrency: snapshot.APIMaxConcurrency,
	}
	if h.ConnBucket == "" {
		h.ConnBucket = h.PoolKey
	}
	return h
}

// connectionHint is SnapshotHint for a resolved connection, whose id may be
// known only from the resolver.
func connectionHint(resolved ResolvedConnection) AdmissionHint {
	h := SnapshotHint(resolved.Snapshot)
	if resolved.ConnectionID != "" {
		h.ConnBucket = resolved.ConnectionID
	}
	return h
}
