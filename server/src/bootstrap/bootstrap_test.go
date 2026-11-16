package bootstrap_test

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"

	"chronicles-decree/server/src/bootstrap"
	"chronicles-decree/server/src/storage"
)

func TestPrepareDeletesPreAuthData(t *testing.T) {
	t.Parallel()
	data := t.TempDir()
	legacy := filepath.Join(data, "App_Core.db")
	db, err := sql.Open("sqlite", legacy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE promptbook (id INTEGER PRIMARY KEY, name TEXT)`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	if err := os.WriteFile(filepath.Join(data, "Chat_1.db"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}

	system, mgr, err := bootstrap.Prepare(data)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	t.Cleanup(func() { _ = system.Close() })
	if _, err := os.Stat(filepath.Join(data, "Chat_1.db")); !os.IsNotExist(err) {
		t.Fatal("old chat database survived reset")
	}
	hasUsers, err := storage.HasTable(filepath.Join(data, storage.SystemFile), "users")
	if err != nil || !hasUsers {
		t.Fatalf("fresh system users table missing: %v", err)
	}
	count, err := mgr.Count(context.Background())
	if err != nil || count != 0 {
		t.Fatalf("fresh setup should have zero users, got %d (%v)", count, err)
	}
}
