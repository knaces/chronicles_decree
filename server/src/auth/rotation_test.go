package auth

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/storage"
)

func fixedClock(t *testing.T) (*Manager, *time.Time) {
	t.Helper()
	m := newManager(t)
	now := time.Date(2026, 11, 21, 12, 0, 0, 0, time.UTC)
	m.now = func() time.Time { return now }
	return m, &now
}

// TestRefreshRotationAndReuse pins the token lifecycle: rotation issues a new
// pair, a parallel replay inside grace gets only an access token, and a replay
// after the window revokes the whole family.
func TestRefreshRotationAndReuse(t *testing.T) {
	t.Parallel()
	m, now := fixedClock(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "rotate", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	dev := DeviceInfo{Token: "device-a", UserAgent: "ua", IP: "10.0.0.5"}
	first, err := m.NewSessionTokens(ctx, acct.ID, dev)
	if err != nil {
		t.Fatalf("tokens: %v", err)
	}
	if first.Access == "" || first.Refresh == "" || first.SessionID == "" {
		t.Fatalf("tokens = %+v", first)
	}
	if !strings.HasPrefix(first.Refresh, refreshVersion+".") {
		t.Fatalf("refresh is not an envelope: %q", first.Refresh)
	}

	second, got, risk, err := m.RefreshSession(ctx, first.Refresh, dev)
	if err != nil || got.ID != acct.ID || risk != "" {
		t.Fatalf("refresh = %+v %+v %q %v", second, got, risk, err)
	}
	if second.Refresh == "" || second.Refresh == first.Refresh || second.Access == first.Access {
		t.Fatalf("rotation did not issue a new pair: %+v", second)
	}

	// Parallel request with the previous refresh token: grace gives an access
	// token only.
	grace, _, _, err := m.RefreshSession(ctx, first.Refresh, dev)
	if err != nil {
		t.Fatalf("grace refresh: %v", err)
	}
	if grace.Access == "" || grace.Refresh != "" {
		t.Fatalf("grace tokens = %+v", grace)
	}

	// After the grace window the old token is reuse: the family is revoked.
	*now = now.Add(refreshGrace + time.Second)
	if _, _, _, err := m.RefreshSession(ctx, first.Refresh, dev); err != ErrUnauthenticated {
		t.Fatalf("reuse err = %v", err)
	}
	if _, _, _, err := m.RefreshSession(ctx, second.Refresh, dev); err != ErrUnauthenticated {
		t.Fatalf("family survived reuse: %v", err)
	}
	if _, err := m.Session(ctx, second.Access); err != ErrUnauthenticated {
		t.Fatalf("access survived reuse: %v", err)
	}
}

// TestRefreshRotationIsAtomic pins B-04: a failed replacement write rolls back
// the consume, so the old refresh token is still usable.
func TestRefreshRotationIsAtomic(t *testing.T) {
	t.Parallel()
	m, now := fixedClock(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "atomic", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	dev := DeviceInfo{Token: "device-a", UserAgent: "ua", IP: "10.0.0.5"}
	first, err := m.NewSessionTokens(ctx, acct.ID, dev)
	if err != nil {
		t.Fatalf("tokens: %v", err)
	}
	newAccess, err := randomTokenRaw(32)
	if err != nil {
		t.Fatalf("access: %v", err)
	}
	// Reuse the existing access-token hash as the replacement refresh hash to
	// force a primary-key failure inside the rotation transaction.
	_, err = m.store.RotateRefreshToken(ctx, hashToken(first.Refresh), now.Unix(),
		int64(refreshGrace/time.Second),
		hashToken(newAccess), now.Add(accessTTL).Unix(),
		hashToken(first.Access), now.Add(refreshTTL).Unix())
	if err == nil {
		t.Fatal("expected replacement insert to fail")
	}
	// The old refresh token was not consumed; a real refresh still succeeds.
	second, _, _, err := m.RefreshSession(ctx, first.Refresh, dev)
	if err != nil {
		t.Fatalf("refresh after rolled-back rotation: %v", err)
	}
	if second.Refresh == "" {
		t.Fatalf("rotation after rollback = %+v", second)
	}
}

// TestConcurrentRefreshUsesGrace pins the overlap: two parallel refreshes with
// one token rotate once and the loser gets an access token, not a family
// revocation or a second refresh row.
func TestConcurrentRefreshUsesGrace(t *testing.T) {
	t.Parallel()
	m, _ := fixedClock(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "parallel", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	dev := DeviceInfo{Token: "device-a", UserAgent: "ua", IP: "10.0.0.5"}
	first, err := m.NewSessionTokens(ctx, acct.ID, dev)
	if err != nil {
		t.Fatalf("tokens: %v", err)
	}
	type result struct {
		tokens Tokens
		err    error
	}
	results := make(chan result, 2)
	for i := 0; i < 2; i++ {
		go func() {
			tokens, _, _, err := m.RefreshSession(ctx, first.Refresh, dev)
			results <- result{tokens: tokens, err: err}
		}()
	}
	var rotated, grace Tokens
	for i := 0; i < 2; i++ {
		got := <-results
		if got.err != nil {
			t.Fatalf("concurrent refresh: %v", got.err)
		}
		if got.tokens.Refresh != "" {
			rotated = got.tokens
		} else {
			grace = got.tokens
		}
	}
	if rotated.Refresh == "" || grace.Access == "" || grace.Refresh != "" {
		t.Fatalf("rotated=%+v grace=%+v", rotated, grace)
	}
	// The winner's refresh token remains usable.
	if _, _, _, err := m.RefreshSession(ctx, rotated.Refresh, dev); err != nil {
		t.Fatalf("winner refresh: %v", err)
	}
}

// TestExpiredFamilyCleanupPersists pins B-20: an expired family is deleted and
// the delete commits instead of being rolled back.
func TestExpiredFamilyCleanupPersists(t *testing.T) {
	t.Parallel()
	m, now := fixedClock(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "expired", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	dev := DeviceInfo{Token: "device-a", UserAgent: "ua", IP: "10.0.0.5"}
	first, err := m.NewSessionTokens(ctx, acct.ID, dev)
	if err != nil {
		t.Fatalf("tokens: %v", err)
	}
	expiredAt := now.Add(refreshTTL + time.Hour)
	_, err = m.store.RotateRefreshToken(ctx, hashToken(first.Refresh), expiredAt.Unix(),
		int64(refreshGrace/time.Second), "access", expiredAt.Add(accessTTL).Unix(),
		"refresh", expiredAt.Add(refreshTTL).Unix())
	if !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expired rotate err = %v", err)
	}
	if _, err := m.store.GetAuthSession(ctx, first.SessionID); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("expired family survived: %v", err)
	}
}

// TestRefreshEnvelopeAndDeviceBinding covers tampering and device changes.
func TestRefreshEnvelopeAndDeviceBinding(t *testing.T) {
	t.Parallel()
	m, _ := fixedClock(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "envelope", "password123", RoleUser)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	dev := DeviceInfo{Token: "device-a", UserAgent: "ua"}
	tokens, err := m.NewSessionTokens(ctx, acct.ID, dev)
	if err != nil {
		t.Fatalf("tokens: %v", err)
	}
	// A different device cookie cannot use the refresh token.
	if _, _, _, err := m.RefreshSession(ctx, tokens.Refresh,
		DeviceInfo{Token: "device-b", UserAgent: "ua"}); err != ErrUnauthenticated {
		t.Fatalf("device mismatch err = %v", err)
	}
	// Tampering with the payload invalidates the signature.
	parts := strings.Split(tokens.Refresh, ".")
	bad := parts[0] + "." + parts[1] + "x." + parts[2]
	if _, _, _, err := m.RefreshSession(ctx, bad, dev); err != ErrUnauthenticated {
		t.Fatalf("tampered envelope err = %v", err)
	}
	// The untouched token still rotates.
	if _, _, _, err := m.RefreshSession(ctx, tokens.Refresh, dev); err != nil {
		t.Fatalf("valid refresh: %v", err)
	}
}

// TestStepUpRiskLifecycle pins the non-blocking verdict and its clear path.
func TestStepUpRiskLifecycle(t *testing.T) {
	t.Parallel()
	m, _ := fixedClock(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "stepup", "password123", RoleUser)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	tokens, err := m.NewSessionTokens(ctx, acct.ID,
		DeviceInfo{Token: "device-a", UserAgent: "ua-a", IP: "10.0.0.5"})
	if err != nil {
		t.Fatalf("tokens: %v", err)
	}
	if _, risk, err := m.SessionWithDevice(ctx, tokens.Access,
		DeviceInfo{Token: "device-a", UserAgent: "ua-a", IP: "10.0.0.9"}); err != nil || risk != "" {
		t.Fatalf("same subnet risk = %q, %v", risk, err)
	}
	if _, risk, err := m.SessionWithDevice(ctx, tokens.Access,
		DeviceInfo{Token: "device-b", UserAgent: "ua-b"}); err != nil || risk != "device-changed" {
		t.Fatalf("device risk = %q, %v", risk, err)
	}
	if err := m.ClearRiskTokens(ctx, tokens.Access, "", DeviceInfo{Token: "device-a", UserAgent: "ua-a", IP: "10.0.0.5"}); err != nil {
		t.Fatalf("clear risk: %v", err)
	}
	if _, risk, err := m.SessionWithDevice(ctx, tokens.Access,
		DeviceInfo{Token: "device-a", UserAgent: "ua-a", IP: "10.0.0.5"}); err != nil || risk != "" {
		t.Fatalf("cleared risk = %q, %v", risk, err)
	}
	// Logout revokes the family through either token.
	if err := m.LogoutTokens(ctx, "", tokens.Refresh); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if _, err := m.Session(ctx, tokens.Access); err != ErrUnauthenticated {
		t.Fatalf("access after logout = %v", err)
	}
}
