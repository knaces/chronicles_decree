package auth

import (
	"context"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
)

func TestIdleLogout(t *testing.T) {
	ctx := context.Background()
	ci := ClientInfo{IP: "127.0.0.1", UserAgent: "test", Loopback: true}
	open := func(t *testing.T, password string) (*Manager, *fakeClock, Session, AuthContext) {
		m, _, clock := openTestManager(t, Policy{AccessTTL: 24 * time.Hour})
		sess, err := m.Setup(ctx, "alice", password, ci)
		if err != nil {
			t.Fatal(err)
		}
		return m, clock, sess, AuthContext{Account: sess.Account, FamilyID: sess.FamilyID}
	}
	alive := func(m *Manager, s Session) bool {
		_, err := m.Authenticate(ctx, s.AccessToken, s.DeviceID, ci)
		if err != nil && !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("Authenticate = %v", err)
		}
		return err == nil
	}
	set := func(m *Manager, ac AuthContext, minutes int64) {
		t.Helper()
		acct, err := m.SetIdleLogout(ctx, ac, minutes)
		if err != nil || acct.IdleLogoutMinutes != minutes {
			t.Fatalf("SetIdleLogout(%d) = %+v, %v", minutes, acct, err)
		}
	}

	t.Run("off by default", func(t *testing.T) {
		m, clock, s, _ := open(t, "password123")
		clock.Advance(20 * time.Hour)
		if n, err := m.EndIdleSessions(ctx); n != 0 || err != nil || !alive(m, s) {
			t.Fatalf("ended %d, %v", n, err)
		}
	})
	t.Run("requests are no activity", func(t *testing.T) {
		m, clock, s, ac := open(t, "password123")
		clock.Advance(time.Hour) // the time starts with the setting
		set(m, ac, 15)
		clock.Advance(16 * time.Minute)
		if !alive(m, s) {
			t.Fatal("ended before the browser had its turn")
		}
		clock.Advance(2 * time.Minute)
		if alive(m, s) {
			t.Fatal("still signed in after the limit")
		}
		// Refused for good, and written down once.
		if _, err := m.Refresh(ctx, s.RefreshToken, s.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("Refresh = %v", err)
		}
		if n, err := m.EndIdleSessions(ctx); n != 0 || err != nil {
			t.Fatalf("ended %d again, %v", n, err)
		}
		events, err := m.ListAudit(ctx, "", 10)
		if err != nil || events[0].Event != AuditEventLogout {
			t.Fatalf("audit = %+v, %v", events, err)
		}
	})
	t.Run("activity moves the limit and never back", func(t *testing.T) {
		m, clock, s, ac := open(t, "password123")
		set(m, ac, 15)
		clock.Advance(15 * time.Minute)
		for _, idle := range []time.Duration{time.Minute, 14 * time.Minute} {
			if err := m.NoteActivity(ctx, ac, idle); err != nil {
				t.Fatal(err)
			}
		}
		clock.Advance(15 * time.Minute)
		if n, err := m.EndIdleSessions(ctx); n != 0 || err != nil || !alive(m, s) {
			t.Fatalf("ended %d, %v", n, err)
		}
		clock.Advance(2 * time.Minute)
		if n, err := m.EndIdleSessions(ctx); n != 1 || err != nil || alive(m, s) {
			t.Fatalf("ended %d, %v", n, err)
		}
	})
	t.Run("an account without a password has no limit", func(t *testing.T) {
		m, clock, s, ac := open(t, "")
		set(m, ac, 15)
		clock.Advance(10 * time.Hour)
		if n, err := m.EndIdleSessions(ctx); n != 0 || err != nil || !alive(m, s) {
			t.Fatalf("ended %d, %v", n, err)
		}
	})
	t.Run("range", func(t *testing.T) {
		m, _, _, ac := open(t, "password123")
		for _, minutes := range []int64{-1, 4, 10081} {
			if _, err := m.SetIdleLogout(ctx, ac, minutes); !apperr.Is(err, apperr.CodeValidation) {
				t.Fatalf("SetIdleLogout(%d) = %v", minutes, err)
			}
		}
	})
}
