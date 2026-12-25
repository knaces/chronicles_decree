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
	if id := restoreID(t, sessions); id != "" {
		t.Errorf("restore id %q without a restore", id)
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
	first := restoreID(t, sessions)
	if first == "" {
		t.Error("the restore left no id")
	}
	if _, _, err := sessions.ResolveSession(ctx, sess.AccessToken, sess.DeviceID, ci); err == nil {
		t.Error("the restore brought back an ended session")
	}
	if _, err := sessions.Refresh(ctx, sess.RefreshToken, sess.DeviceID, ci); err == nil {
		t.Error("the restored session was refreshed")
	}

	// Restoring the same backup again is another restore.
	m = newTestManager(dataDir, db, nil, Options{})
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
	if again := restoreID(t, sessions); again == "" || again == first {
		t.Errorf("second restore id %q, first %q", again, first)
	}
}

func restoreID(t *testing.T, m *auth.Manager) string {
	t.Helper()
	id, err := m.RestoreID(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return id
}
