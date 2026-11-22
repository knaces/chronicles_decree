package auth

import (
	"context"
	"testing"
)

// TestSessionAttestation pins the device binding and the non-blocking risk
// verdicts: device changes are stronger than UA/IP changes, and a same-subnet
// request stays quiet.
func TestSessionAttestation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "attest", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	login := DeviceInfo{Token: "device-a", UserAgent: "ua-desktop", IP: "10.0.0.5"}
	token, _, err := m.NewSessionWithDevice(ctx, acct.ID, login)
	if err != nil {
		t.Fatalf("new session: %v", err)
	}

	check := func(name string, dev DeviceInfo, want string) {
		t.Helper()
		_, risk, err := m.SessionWithDevice(ctx, token, dev)
		if err != nil {
			t.Fatalf("%s session: %v", name, err)
		}
		if risk != want {
			t.Fatalf("%s risk = %q, want %q", name, risk, want)
		}
	}
	check("same", login, "")
	check("same subnet", DeviceInfo{Token: "device-a", UserAgent: "ua-desktop", IP: "10.0.0.99"}, "")
	check("ip", DeviceInfo{Token: "device-a", UserAgent: "ua-desktop", IP: "10.0.1.5"}, "ip-changed")
	check("ua", DeviceInfo{Token: "device-a", UserAgent: "ua-mobile", IP: "10.0.1.5"}, "ua-changed")
	check("device", DeviceInfo{Token: "device-b", UserAgent: "ua-mobile", IP: "10.0.1.5"}, "device-changed")

	// A mismatch never invalidates the session.
	if _, err := m.Session(ctx, token); err != nil {
		t.Fatalf("session invalid after attestation: %v", err)
	}
}
