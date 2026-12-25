package auth

import (
	"math"
	"sort"
	"sync"
	"time"

	"chronicles-decree/server/internal/apperr"
)

// throttle is the unified in-memory verification limiter keyed
// "<action>|<account>|<ip>". Attempts are counted inside Window; reaching
// MaxAttempts locks the key for Lockout. After the lockout (or a Window-sized
// idle gap) the entry resets.
type throttle struct {
	policy  ThrottlePolicy
	now     func() time.Time
	mu      sync.Mutex
	entries map[string]*throttleEntry
}

type throttleEntry struct {
	attempts    int
	windowStart time.Time
	lockedUntil time.Time
}

func newThrottle(policy ThrottlePolicy, now func() time.Time) *throttle {
	return &throttle{
		policy:  policy,
		now:     now,
		entries: make(map[string]*throttleEntry),
	}
}

func throttleKey(action, account, ip string) string {
	return action + "|" + account + "|" + ip
}

// Allow counts an attempt that is about to be verified, or returns a throttled
// error with the remaining lockout in whole seconds (rounded up). Counting
// before the check keeps attempts sent at the same moment inside the limit.
// Attempt number MaxAttempts still runs and starts the lockout; a success
// clears it through Reset.
func (t *throttle) Allow(key string) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	e := t.entries[key]
	if e != nil && !e.lockedUntil.IsZero() {
		if now.Before(e.lockedUntil) {
			retryAfter := int(math.Ceil(e.lockedUntil.Sub(now).Seconds()))
			return apperr.Throttled("too many attempts; try again later", max(retryAfter, 1))
		}
		*e = throttleEntry{}
	}
	if e == nil {
		e = &throttleEntry{windowStart: now} // set first: pruning evicts the oldest
		t.entries[key] = e
		if len(t.entries) > throttlePruneThreshold {
			t.pruneLocked(now)
		}
	}
	if e.windowStart.IsZero() || now.Sub(e.windowStart) >= t.policy.Window {
		e.windowStart = now
		e.attempts = 0
	}
	e.attempts++
	if e.attempts >= t.policy.MaxAttempts {
		*e = throttleEntry{lockedUntil: now.Add(t.policy.Lockout)}
	}
	return nil
}

// Reset clears the counter for a key after a successful verification.
func (t *throttle) Reset(key string) {
	t.mu.Lock()
	delete(t.entries, key)
	t.mu.Unlock()
}

func (t *throttle) pruneLocked(now time.Time) {
	for k, e := range t.entries {
		if !e.lockedUntil.IsZero() {
			if !now.Before(e.lockedUntil) {
				delete(t.entries, k)
			}
			continue
		}
		if !e.windowStart.IsZero() && now.Sub(e.windowStart) >= t.policy.Window {
			delete(t.entries, k)
		}
	}
	// Hard bound: after pruning expired entries, evict the oldest entries so
	// an attacker cycling keys cannot grow the map without limit.
	if len(t.entries) <= throttlePruneThreshold {
		return
	}
	type keyAge struct {
		key string
		at  time.Time
	}
	ages := make([]keyAge, 0, len(t.entries))
	for k, e := range t.entries {
		at := e.windowStart
		if !e.lockedUntil.IsZero() && (at.IsZero() || e.lockedUntil.Before(at)) {
			at = e.lockedUntil
		}
		ages = append(ages, keyAge{key: k, at: at})
	}
	sort.Slice(ages, func(i, j int) bool {
		if ages[i].at.Equal(ages[j].at) {
			return ages[i].key < ages[j].key
		}
		return ages[i].at.Before(ages[j].at)
	})
	excess := len(t.entries) - throttlePruneThreshold
	for i := 0; i < excess && i < len(ages); i++ {
		delete(t.entries, ages[i].key)
	}
}

// LinkMissed counts a request for a public link that does not work, or returns
// a throttled error once the address has made too many.
func (m *Manager) LinkMissed(ci ClientInfo) error {
	return m.linkMisses.Allow(throttleKey("public_link", "", ci.IP))
}
