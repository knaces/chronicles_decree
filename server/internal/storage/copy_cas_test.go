package storage

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestCopyClosedDB(t *testing.T) {
	ctx := context.Background()
	srcDir := t.TempDir()
	src := filepath.Join(srcDir, "Chat_x.db")

	// Missing source is not an error and creates nothing.
	missingDest := filepath.Join(t.TempDir(), "out", "Chat_x.db")
	if err := CopyClosedDB(ctx, src, missingDest); err != nil {
		t.Fatalf("CopyClosedDB(missing) = %v, want nil", err)
	}
	if _, err := os.Stat(missingDest); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing copy created destination: %v", err)
	}

	// Build a real SQLite WAL database whose committed row exists only in the
	// WAL sidecar when copied (simulating a closed/crash-left database).
	liveDir := t.TempDir()
	live := filepath.Join(liveDir, "App_Core.db")
	liveDB, err := Open(ctx, live, System)
	if err != nil {
		t.Fatalf("open live: %v", err)
	}
	if err := liveDB.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('wal_key','"wal_value"',1,1,1)`)
		return err
	}); err != nil {
		_ = liveDB.Close()
		t.Fatalf("write live: %v", err)
	}
	if err := copyDBFile(live, src); err != nil {
		_ = liveDB.Close()
		t.Fatalf("copy main: %v", err)
	}
	walInfo, walErr := os.Stat(live + "-wal")
	if walErr != nil || walInfo.Size() == 0 {
		_ = liveDB.Close()
		t.Fatalf("live WAL missing/empty: info=%v err=%v", walInfo, walErr)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Lstat(live + suffix); err == nil {
			if err := copyDBFile(live+suffix, src+suffix); err != nil {
				_ = liveDB.Close()
				t.Fatalf("copy sidecar %s: %v", suffix, err)
			}
		}
	}
	if err := liveDB.Close(); err != nil {
		t.Fatalf("close live: %v", err)
	}

	dest := filepath.Join(t.TempDir(), "out", "App_Core.db")
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		t.Fatal(err)
	}
	// Pre-existing stale sidecars at the destination are removed.
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := os.WriteFile(dest+suffix, []byte("stale"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := CopyClosedDB(ctx, src, dest); err != nil {
		t.Fatalf("CopyClosedDB: %v", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, err := os.Stat(dest + suffix); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("destination sidecar %s survived: %v", suffix, err)
		}
	}
	assertSystemConfigRow(t, dest, "wal_key", `"wal_value"`)

	// Non-regular source is rejected.
	dirSrc := filepath.Join(srcDir, "Chat_dir.db")
	if err := os.Mkdir(dirSrc, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := CopyClosedDB(ctx, dirSrc, filepath.Join(t.TempDir(), "dir.db")); err == nil {
		t.Fatal("CopyClosedDB(directory) = nil, want error")
	}

	// Non-regular sidecar is skipped without failing the copy.
	skipSrc := filepath.Join(srcDir, "Chat_skip.db")
	skipDB, err := Open(ctx, skipSrc, System)
	if err != nil {
		t.Fatalf("open skip: %v", err)
	}
	if err := skipDB.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('skip_key','"skip_value"',1,1,1)`)
		return err
	}); err != nil {
		_ = skipDB.Close()
		t.Fatal(err)
	}
	if err := skipDB.Close(); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(skipSrc+"-wal", 0o755); err != nil {
		t.Fatal(err)
	}
	skipDest := filepath.Join(t.TempDir(), "skip", "Chat_skip.db")
	if err := CopyClosedDB(ctx, skipSrc, skipDest); err != nil {
		t.Fatalf("CopyClosedDB(non-regular sidecar) = %v", err)
	}
	if _, err := os.Stat(skipDest + "-wal"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("non-regular sidecar copied: %v", err)
	}
	assertSystemConfigRow(t, skipDest, "skip_key", `"skip_value"`)
}

func assertSystemConfigRow(t *testing.T, path, key, want string) {
	t.Helper()
	ctx := context.Background()
	db, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("open %s: %v", path, err)
	}
	defer db.Close()
	var value string
	if err := db.Read(ctx, func(tx Tx) error {
		return tx.QueryRow(ctx, `SELECT value_json FROM system_config WHERE key = ?`, key).Scan(&value)
	}); err != nil {
		t.Fatalf("read %s from %s: %v", key, path, err)
	}
	if value != want {
		t.Fatalf("%s = %q, want %q", key, value, want)
	}
}

func TestExecCAS(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	if err := db.Write(ctx, func(tx Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('k', '"a"', 1, 1, 1)`)
		return err
	}); err != nil {
		t.Fatalf("insert: %v", err)
	}

	var matched bool
	if err := db.Write(ctx, func(tx Tx) error {
		var err error
		matched, err = ExecCAS(ctx, tx, `UPDATE system_config SET value_json = '"b"', revision = revision + 1 WHERE key = ? AND revision = ?`, "k", 1)
		return err
	}); err != nil || !matched {
		t.Fatalf("matching CAS update = %v, %v; want true, nil", matched, err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		var err error
		matched, err = ExecCAS(ctx, tx, `UPDATE system_config SET value_json = '"c"', revision = revision + 1 WHERE key = ? AND revision = ?`, "k", 1)
		return err
	}); err != nil || matched {
		t.Fatalf("stale CAS update = %v, %v; want false, nil", matched, err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		var err error
		matched, err = ExecCAS(ctx, tx, `DELETE FROM system_config WHERE key = ? AND revision = ?`, "missing", 1)
		return err
	}); err != nil || matched {
		t.Fatalf("missing CAS delete = %v, %v; want false, nil", matched, err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		var err error
		matched, err = ExecCAS(ctx, tx, `DELETE FROM system_config WHERE key = ? AND revision = ?`, "k", 2)
		return err
	}); err != nil || !matched {
		t.Fatalf("matching CAS delete = %v, %v; want true, nil", matched, err)
	}
	if err := db.Write(ctx, func(tx Tx) error {
		ok, err := ExecCAS(ctx, tx, `UPDATE no_such_table SET value_json = 1`)
		if err == nil || ok {
			t.Fatalf("bad CAS statement = %v, %v; want error", ok, err)
		}
		return nil
	}); err != nil {
		t.Fatalf("bad CAS write: %v", err)
	}
}
