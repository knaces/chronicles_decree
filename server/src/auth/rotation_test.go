package auth

import (
	"context"
	"strings"
	"testing"
	"time"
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
