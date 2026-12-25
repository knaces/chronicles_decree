package auth

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestGraceZeroDisablesReplay(t *testing.T) {
	policy := testPolicy()
	policy.Grace = 0
	policy.GraceSet = true
	m, _, clock := openTestManager(t, policy)
	if m.policy.Grace != 0 {
		t.Fatalf("explicit grace zero became %s", m.policy.Grace)
	}
	ci := testCI()
	s := setupAdmin(t, m, ci)

	rotated, err := m.Refresh(context.Background(), s.RefreshToken, s.DeviceID, ci)
	if err != nil {
		t.Fatalf("refresh: %v", err)
	}
	if rotated.RefreshToken == s.RefreshToken {
		t.Fatal("refresh did not rotate")
	}
	// Replaying the previous token immediately is rejected even though the
	// normal 30s grace window would cover it, and revokes the family.
	if _, err := m.Refresh(context.Background(), s.RefreshToken, s.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("immediate replay with grace disabled = %v, want unauthorized", err)
	}
	if _, err := m.Refresh(context.Background(), rotated.RefreshToken, rotated.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("winning token after replay revocation = %v, want unauthorized", err)
	}
	clock.Advance(time.Second)
}

func TestThrottleMapIsBounded(t *testing.T) {
	now := time.UnixMilli(1_700_000_000_000)
	tr := newThrottle(ThrottlePolicy{MaxAttempts: 5, Window: time.Hour, Lockout: time.Hour}, func() time.Time { return now })
	for i := 0; i < throttlePruneThreshold+500; i++ {
		if err := tr.Allow(throttleKey(actionLogin, "acct", "10.0.0."+itoa(i))); err != nil {
			t.Fatal(err)
		}
	}
	tr.mu.Lock()
	size := len(tr.entries)
	tr.mu.Unlock()
	if size > throttlePruneThreshold {
		t.Fatalf("throttle map size = %d, want <= %d", size, throttlePruneThreshold)
	}
}

// Attempts sent at the same moment all pass the check before any of them fails.
func TestThrottleCountsAttemptsBeforeTheyFail(t *testing.T) {
	now := time.UnixMilli(1_700_000_000_000)
	tr := newThrottle(ThrottlePolicy{MaxAttempts: 5, Window: time.Hour, Lockout: time.Hour}, func() time.Time { return now })
	for i := range throttlePruneThreshold { // a full map must not hide new keys
		if err := tr.Allow("filler" + itoa(i)); err != nil {
			t.Fatal(err)
		}
	}
	allowed := 0
	for range 20 {
		if tr.Allow("k") == nil {
			allowed++
		}
	}
	if allowed != 5 {
		t.Fatalf("%d attempts allowed, want 5", allowed)
	}
	tr.Reset("k")
	if err := tr.Allow("k"); err != nil {
		t.Fatalf("after a success: %v", err)
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
