package generation

import (
	"context"
	"time"
)

func defaultProfileSettings() ProfileSettings {
	return ProfileSettings{
		APISlots:        2,
		ConnectionSlots: 4,
		MaxGlobalJobs:   32,
		MaxChatJobs:     32,
		Adaptive: AdaptiveSettings{
			Enabled:             true,
			MinConcurrency:      2,
			PoolMax:             32,
			IncrementTimerSecs:  60,
			InitialCooldownSecs: 5,
			MaxCooldownSecs:     60,
			MaxRetryWaitSecs:    60,
			MaxAttempts:         5,
		},
	}
}

func normalizeAdaptiveSettings(a AdaptiveSettings) AdaptiveSettings {
	if a.MinConcurrency <= 0 {
		a.MinConcurrency = 1
	}
	if a.PoolMax <= 0 {
		a.PoolMax = 32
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
	if s.APISlots <= 0 {
		s.APISlots = 2
	}
	if s.ConnectionSlots <= 0 {
		s.ConnectionSlots = 4
	}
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
	active          int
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

// ensurePoolLocked returns the pool for key, creating it with its initial
// adaptive limit. Caller holds m.mu.
func (m *Manager) ensurePoolLocked(key string, settings ProfileSettings, now int64) *poolState {
	if p := m.pools[key]; p != nil {
		if settings.Adaptive.Enabled {
			p.limit = clampInt(p.limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)
		}
		return p
	}
	limit := settings.Adaptive.PoolMax
	if settings.Adaptive.Enabled {
		limit = settings.Adaptive.MinConcurrency
	}
	p := &poolState{
		key:             key,
		limit:           clampInt(limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax),
		currentCooldown: initialCooldownMs(settings),
		lastIncrement:   now,
	}
	m.pools[key] = p
	return p
}

// tickPoolLocked applies the adaptive increment timer. Caller holds m.mu.
func tickPoolLocked(p *poolState, settings ProfileSettings, now int64) {
	if p == nil || !settings.Adaptive.Enabled {
		return
	}
	p.limit = clampInt(p.limit, settings.Adaptive.MinConcurrency, settings.Adaptive.PoolMax)
	if p.limit < settings.Adaptive.PoolMax {
		if p.lastIncrement == 0 {
			p.lastIncrement = now
		} else if now-p.lastIncrement >= incrementTimerMs(settings) {
			p.limit++
			if p.limit > settings.Adaptive.PoolMax {
				p.limit = settings.Adaptive.PoolMax
			}
			p.lastIncrement = now
		}
	}
}

// applyThrottleLocked records exactly one throttle on identityKey, assigns the
// pool cooldown, doubles the next cooldown up to max_cooldown_secs, and
// returns the wait duration to use (max of retryAfter and the pool cooldown,
// capped by max_retry_wait_secs). Caller holds m.mu.
func (m *Manager) applyThrottleLocked(identityKey string, retryAfter time.Duration, settings ProfileSettings, now int64) time.Duration {
	retryMs := retryAfter.Milliseconds()
	if retryMs < 0 {
		retryMs = 0
	}
	waitMs := retryMs
	if identityKey != "" {
		p := m.ensurePoolLocked(identityKey, settings, now)
		if settings.Adaptive.Enabled {
			if p.currentCooldown < 0 {
				p.currentCooldown = 0
			}
			poolWait := p.currentCooldown
			if max := maxCooldownMs(settings); max > 0 && poolWait > max {
				poolWait = max
			}
			p.cooldownUntil = now + poolWait
			next := p.currentCooldown * 2
			if max := maxCooldownMs(settings); max > 0 && next > max {
				next = max
			}
			p.currentCooldown = next
			if poolWait > waitMs {
				waitMs = poolWait
			}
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

// NoteThrottle applies one provider throttle to the pool identified by
// identityKey and returns the wait duration to use for the retry. Each call is
// one throttle: the cooldown doubles once per call and decays on success.
func (m *Manager) NoteThrottle(identityKey string, retryAfter time.Duration, network bool) time.Duration {
	return m.applyThrottle(identityKey, retryAfter, network)
}

func (m *Manager) applyThrottle(identityKey string, retryAfter time.Duration, network bool) time.Duration {
	settings, err := m.currentProfileSettings(context.Background())
	if err != nil {
		settings = defaultProfileSettings()
	}
	now := m.nowMs()
	m.mu.Lock()
	wait := m.applyThrottleLocked(identityKey, retryAfter, settings, now)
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
	ConnBucket     string
	PoolKey        string
	MaxConcurrency int
}

// AdmissionHintRequest describes one scheduled job for hint resolution.
type AdmissionHintRequest struct {
	Owner      Owner
	Kind       JobKind
	ActionType string
	Payload    map[string]any
}

func (m *Manager) resolveAdmissionHint(ctx context.Context, rec *actionRecord) AdmissionHint {
	if rec == nil || rec.Kind == "" || rec.IsCancel {
		return AdmissionHint{}
	}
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
		if !rec.TextAction {
			return AdmissionHint{}
		}
	}
	if !rec.TextAction || m.opts.ConnectionResolver == nil {
		return AdmissionHint{}
	}
	resolved, err := m.opts.ConnectionResolver(ctx, ConnectionQuery{
		ChatID:   rec.Owner.ID,
		CallKind: CallScene,
	})
	if err != nil {
		return AdmissionHint{}
	}
	return connectionHint(resolved)
}

// connectionHint is the admission constraint of a call on one resolved
// connection.
func connectionHint(resolved ResolvedConnection) AdmissionHint {
	h := AdmissionHint{
		PoolKey:        resolved.Snapshot.ProviderIdentityKey,
		MaxConcurrency: resolved.Snapshot.MaxConcurrency,
	}
	if resolved.ConnectionID != "" {
		h.ConnBucket = resolved.ConnectionID
	} else {
		h.ConnBucket = h.PoolKey
	}
	return h
}
