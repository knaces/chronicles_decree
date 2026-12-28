package backup

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/publiclink"
	"chronicles-decree/server/internal/storage"
)

// A session signed out, or a public link revoked, after the backup was made
// does not come back with it.
func TestRestoreEndsSessionsAndLinks(t *testing.T) {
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
	link, token, err := publiclink.New(db, nil).Create(ctx, sess.Account.ID,
		publiclink.Ref{Kind: publiclink.KindChat, OwnerID: "c", MediaID: "m"}, "v", 0)
	if err != nil {
		t.Fatal(err)
	}
	m := newTestManager(dataDir, db, nil, Options{})
	created, err := m.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := publiclink.New(db, nil).Revoke(ctx, sess.Account.ID, link.ID); err != nil {
		t.Fatal(err)
	}
	if err := sessions.Logout(ctx, sess.RefreshToken, false); err != nil {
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
	if _, err := publiclink.New(db, nil).Find(ctx, token); err == nil {
		t.Error("the restore brought back a revoked public link")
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
