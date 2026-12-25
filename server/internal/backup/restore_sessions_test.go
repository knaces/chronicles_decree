package backup

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/storage"
)

// A session signed out after the backup was made stays signed out.
func TestRestoreEndsSessions(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	open := func() (*storage.DB, *auth.Manager) {
		t.Helper()
		db, err := storage.Open(ctx, filepath.Join(dataDir, systemFile), storage.System)
		if err != nil {
			t.Fatal(err)
		}
		m, err := auth.Open(db, auth.Policy{AccessTTL: time.Hour, RefreshTTL: 24 * time.Hour}, time.Now)
		if err != nil {
			t.Fatal(err)
		}
		return db, m
	}
	db, sessions := open()
	ci := auth.ClientInfo{IP: "127.0.0.1", UserAgent: "test", Loopback: true}
	sess, err := sessions.Setup(ctx, "local", "", ci)
	if err != nil {
		t.Fatal(err)
	}
	m := newTestManager(dataDir, db, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := sessions.Logout(ctx, sess.RefreshToken); err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(ctx, created.Name); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := ApplyPending(ctx, dataDir); err != nil {
		t.Fatal(err)
	}
	db, sessions = open()
	defer db.Close()
	if _, _, err := sessions.ResolveSession(ctx, sess.AccessToken, sess.DeviceID, ci); err == nil {
		t.Error("the restore brought back an ended session")
	}
	if _, err := sessions.Refresh(ctx, sess.RefreshToken, sess.DeviceID, ci); err == nil {
		t.Error("the restored session was refreshed")
	}
}
