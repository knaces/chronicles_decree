package auth

import (
	"context"
	"errors"
	"testing"
	"time"

	"chronicles-decree/server/src/storage"
)

func newManager(t *testing.T) *Manager {
	t.Helper()
	store, err := storage.OpenSystem(t.TempDir())
	if err != nil {
		t.Fatalf("open system: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return New(store)
}

func TestSetupAndModes(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	required, err := m.SetupRequired(ctx)
	if err != nil || !required {
		t.Fatalf("setup required = %v, %v", required, err)
	}
	mode, err := m.Mode(ctx)
	if err != nil || mode != ModeSingle {
		t.Fatalf("mode = %q, %v", mode, err)
	}
	acct, err := m.Create(ctx, "Admin", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if acct.Username != "admin" || acct.Role != RoleAdmin {
		t.Fatalf("account = %+v", acct)
	}
	if !acct.PasswordSet {
		t.Fatalf("account should have a password: %+v", acct)
	}
	if _, err := m.Create(ctx, "admin", "password123", RoleUser); err != ErrUsernameTaken {
		t.Fatalf("duplicate err = %v", err)
	}
	if err := m.SetRole(ctx, acct.ID, RoleUser); err == nil {
		t.Fatal("single-mode account must stay admin")
	}
	if err := m.SetMode(ctx, ModeMulti); err != nil {
		t.Fatalf("set mode: %v", err)
	}
	if mode, _ := m.Mode(ctx); mode != ModeMulti {
		t.Fatalf("mode = %q", mode)
	}
}

func TestAuthenticationAndSessions(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "user", "password123", RoleUser)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := m.Authenticate(ctx, "user", "wrong"); err != ErrInvalidCredentials {
		t.Fatalf("wrong password err = %v", err)
	}
	got, err := m.Authenticate(ctx, "USER", "password123")
	if err != nil || got.ID != acct.ID {
		t.Fatalf("auth = %+v, %v", got, err)
	}
	token, _, err := m.NewSession(ctx, acct.ID)
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	fromSession, err := m.Session(ctx, token)
	if err != nil || fromSession.ID != acct.ID {
		t.Fatalf("session lookup = %+v, %v", fromSession, err)
	}
	if err := m.Logout(ctx, token); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if _, err := m.Session(ctx, token); err != ErrUnauthenticated {
		t.Fatalf("after logout err = %v", err)
	}
}

func TestSessionExpiry(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	acct, err := m.CreateBootstrap(ctx, "user", RoleAdmin)
	if err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	token, _, err := m.NewSession(ctx, acct.ID)
	if err != nil {
		t.Fatalf("session: %v", err)
	}
	m.now = func() time.Time { return time.Now().Add(31 * 24 * time.Hour) }
	if _, err := m.Session(ctx, token); err != ErrUnauthenticated {
		t.Fatalf("expired session err = %v", err)
	}
}

func TestPasswordValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	if _, err := m.Create(context.Background(), "short", "short", RoleUser); err == nil {
		t.Fatal("short password should fail")
	}
}

func TestLastAdminProtection(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	one, err := m.Create(ctx, "one", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create one: %v", err)
	}
	two, err := m.Create(ctx, "two", "password123", RoleAdmin)
	if err != nil {
		t.Fatalf("create two: %v", err)
	}
	if err := m.SetMode(ctx, ModeMulti); err != nil {
		t.Fatalf("set multi: %v", err)
	}
	if err := m.SetRole(ctx, one.ID, RoleUser); err != nil {
		t.Fatalf("demote with another admin: %v", err)
	}
	if err := m.SetRole(ctx, two.ID, RoleUser); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("demote last admin err = %v", err)
	}
	if err := m.Delete(ctx, two.ID); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("delete last admin err = %v", err)
	}
	// A pending admin cannot log in, so it does not satisfy the guard.
	pending, err := m.CreatePending(ctx, "pending-admin", RoleAdmin)
	if err != nil {
		t.Fatalf("pending admin: %v", err)
	}
	if err := m.Delete(ctx, two.ID); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("pending admin counted as active: %v", err)
	}
	if err := m.Delete(ctx, pending.ID); err != nil {
		t.Fatalf("delete pending admin: %v", err)
	}
}

func TestSessionManagement(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	acct, err := m.Create(ctx, "user", "password123", RoleUser)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	first, _, err := m.NewSession(ctx, acct.ID)
	if err != nil {
		t.Fatalf("first session: %v", err)
	}
	if _, _, err := m.NewSession(ctx, acct.ID); err != nil {
		t.Fatalf("second session: %v", err)
	}
	sessions, err := m.ListSessions(ctx, acct.ID, first)
	if err != nil {
		t.Fatalf("list sessions: %v", err)
	}
	if len(sessions) != 2 {
		t.Fatalf("sessions = %d, want 2", len(sessions))
	}
	var other string
	for _, s := range sessions {
		if s.Current {
			if s.ID == "" {
				t.Fatal("current session has no public id")
			}
		} else {
			other = s.ID
		}
	}
	if other == "" {
		t.Fatal("no non-current session")
	}
	if err := m.RevokeSession(ctx, acct.ID, other); err != nil {
		t.Fatalf("revoke: %v", err)
	}
	sessions, _ = m.ListSessions(ctx, acct.ID, first)
	if len(sessions) != 1 || !sessions[0].Current {
		t.Fatalf("after revoke = %+v", sessions)
	}
	third, _, err := m.NewSession(ctx, acct.ID)
	if err != nil {
		t.Fatalf("third session: %v", err)
	}
	if n, err := m.RevokeOtherSessions(ctx, acct.ID, first); err != nil || n != 1 {
		t.Fatalf("revoke others = %d, %v", n, err)
	}
	if _, err := m.Session(ctx, third); err != ErrUnauthenticated {
		t.Fatalf("revoked session = %v", err)
	}
}

func TestInvitations(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	pending, err := m.CreatePending(ctx, "invitee", RoleUser)
	if err != nil {
		t.Fatalf("pending: %v", err)
	}
	if pending.PasswordSet {
		t.Fatal("pending account should not have a password")
	}
	token, expires, err := m.CreateInvitation(ctx, pending.ID)
	if err != nil {
		t.Fatalf("invite: %v", err)
	}
	if !expires.After(time.Now()) {
		t.Fatalf("invite expired immediately: %v", expires)
	}
	info, err := m.ValidateInvitation(ctx, token)
	if err != nil || info.Username != "invitee" {
		t.Fatalf("validate = %+v, %v", info, err)
	}
	accepted, err := m.AcceptInvitation(ctx, token, "password123")
	if err != nil {
		t.Fatalf("accept: %v", err)
	}
	if !accepted.PasswordSet {
		t.Fatalf("accepted account has no password: %+v", accepted)
	}
	if _, err := m.ValidateInvitation(ctx, token); !errors.Is(err, ErrInvalidInvitation) {
		t.Fatalf("reused invite err = %v", err)
	}
}
