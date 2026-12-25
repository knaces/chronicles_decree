package backup

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func TestDatabases(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})

	sizes, err := m.Databases(ctx, false)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{systemFile, "users/acct1/profile.db", "users/acct1/chats/Chat_1.db"}
	if len(sizes.Databases) != len(want) || sizes.Integrity != "" || sizes.CheckedAt != 0 {
		t.Fatalf("sizes = %+v", sizes)
	}
	var total int64
	for i, db := range sizes.Databases {
		if db.Path != want[i] || db.Bytes == 0 || db.Integrity != "" {
			t.Fatalf("database %d = %+v", i, db)
		}
		total += db.Bytes + db.WALBytes
	}
	if sizes.Bytes != total || sizes.Databases[1].AccountID != "acct1" || sizes.Databases[0].AccountID != "" {
		t.Fatalf("sizes = %+v", sizes)
	}

	checked, err := m.Databases(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	if checked.Integrity != IntegrityOK || checked.CheckedAt == 0 {
		t.Fatalf("checked = %+v", checked)
	}
	chatPath := filepath.Join(f.dataDir, "users", "acct1", "chats", "Chat_1.db")
	if _, err := os.Stat(chatPath + "-wal"); !os.IsNotExist(err) {
		t.Fatalf("check left a WAL file: %v", err)
	}

	raw, err := os.ReadFile(chatPath)
	if err != nil {
		t.Fatal(err)
	}
	for i := 4096; i < len(raw); i++ {
		raw[i] = 0xff
	}
	if err := os.WriteFile(chatPath, raw, 0o600); err != nil {
		t.Fatal(err)
	}
	checked, err = m.Databases(ctx, true)
	if err != nil {
		t.Fatal(err)
	}
	chat := checked.Databases[2]
	if checked.Integrity != IntegrityCorrupt || chat.Integrity != IntegrityCorrupt || len(chat.Problems) == 0 ||
		checked.Databases[0].Integrity != IntegrityOK {
		t.Fatalf("damaged = %+v", checked)
	}

	m.checkMu.Lock()
	defer m.checkMu.Unlock()
	if _, err := m.Databases(ctx, true); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("second check err = %v, want busy", err)
	}
	if _, err := m.Databases(ctx, false); err != nil {
		t.Fatalf("sizes during a check: %v", err)
	}
}

// A check must neither wait for a write transaction nor hold one up.
func TestCheckDuringWrite(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	err := f.systemDB.Write(ctx, func(tx storage.Tx) error {
		out, err := m.Databases(ctx, true)
		if err == nil && out.Integrity != IntegrityOK {
			t.Errorf("check during a write = %+v", out)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
