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

	if err := os.WriteFile(src, []byte("main"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(src+"-wal", []byte("wal"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(src+"-shm", []byte("shm"), 0o644); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "out", "Chat_x.db")
	if err := CopyClosedDB(ctx, src, dest); err != nil {
		t.Fatalf("CopyClosedDB: %v", err)
	}
	for path, want := range map[string]string{
		dest:          "main",
		dest + "-wal": "wal",
		dest + "-shm": "shm",
	} {
		got, err := os.ReadFile(path)
		if err != nil || string(got) != want {
			t.Fatalf("copied %q = %q, %v; want %q", path, got, err, want)
		}
	}

	// Existing destination is overwritten.
	if err := os.WriteFile(src, []byte("main2"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := CopyClosedDB(ctx, src, dest); err != nil {
		t.Fatalf("CopyClosedDB overwrite: %v", err)
	}
	got, err := os.ReadFile(dest)
	if err != nil || string(got) != "main2" {
		t.Fatalf("overwritten dest = %q, %v; want main2", got, err)
	}

	// Non-regular source is rejected.
	dirSrc := filepath.Join(srcDir, "Chat_dir.db")
	if err := os.Mkdir(dirSrc, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := CopyClosedDB(ctx, dirSrc, filepath.Join(t.TempDir(), "dir.db")); err == nil {
		t.Fatal("CopyClosedDB(directory) = nil, want error")
	}

	// Non-regular sidecar is skipped without failing the copy.
	skipDir := filepath.Join(srcDir, "Chat_skip.db")
	if err := os.WriteFile(skipDir, []byte("plain"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(skipDir+"-wal", 0o755); err != nil {
		t.Fatal(err)
	}
	skipDest := filepath.Join(t.TempDir(), "skip", "Chat_skip.db")
	if err := CopyClosedDB(ctx, skipDir, skipDest); err != nil {
		t.Fatalf("CopyClosedDB(non-regular sidecar) = %v", err)
	}
	if _, err := os.Stat(skipDest + "-wal"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("non-regular sidecar copied: %v", err)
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
