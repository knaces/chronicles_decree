package space_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/space"
)

func TestCheckDatabase(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	m := space.NewManager(dataDir, loadShippedDefaults(t), newTestClock().Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })
	const accountID = "acct-check"
	chatPath := filepath.Join(space.ChatDir(dataDir, accountID), "Chat_c1.db")
	writeClosedChatDB(t, chatPath, "r1")

	check := func(when, path string) {
		t.Helper()
		if problems, err := m.CheckDatabase(ctx, accountID, path); err != nil || len(problems) != 0 {
			t.Fatalf("%s: problems = %v, err = %v", when, problems, err)
		}
	}
	check("closed space", chatPath)

	sp, release, err := m.BeginUse(ctx, accountID)
	if err != nil {
		t.Fatal(err)
	}
	check("open profile", space.ProfileDBPath(dataDir, accountID))
	check("closed chat", chatPath)
	sess, err := sp.Chats.Acquire(ctx, "c1")
	if err != nil {
		t.Fatal(err)
	}
	sess.Release()
	check("open chat", chatPath)
	if _, err := m.CheckDatabase(ctx, accountID, filepath.Join(dataDir, "App_Core.db")); err == nil {
		t.Fatal("check accepted a path outside the account")
	}
	if err := sp.Chats.Delete(ctx, "c1"); err != nil {
		t.Fatalf("delete after check: %v", err)
	}
	release()
	if err := m.Delete(ctx, accountID); err != nil {
		t.Fatalf("account delete after check: %v", err)
	}
}
