package storage

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestCheckpointReportsBusy(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "busy-checkpoint.db")
	dbA, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("open A: %v", err)
	}
	defer dbA.Close()
	dbB, err := Open(ctx, path, System)
	if err != nil {
		t.Fatalf("open B: %v", err)
	}
	defer dbB.Close()
	conn, err := dbB.sql.Conn(ctx)
	if err != nil {
		t.Fatalf("B conn: %v", err)
	}
	if _, err := conn.ExecContext(ctx, `PRAGMA busy_timeout = 0`); err != nil {
		conn.Close()
		t.Fatalf("busy_timeout: %v", err)
	}
	_ = conn.Close()

	entered := make(chan struct{})
	release := make(chan struct{})
	writerDone := make(chan error, 1)
	go func() {
		writerDone <- dbA.Write(ctx, func(tx Tx) error {
			if _, err := tx.Exec(ctx, `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('a', '1', 1, 1, 1)`); err != nil {
				return err
			}
			close(entered)
			<-release
			return nil
		})
	}()
	<-entered
	err = dbB.Checkpoint(ctx)
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("Checkpoint during open write tx = %v, want ErrBusy", err)
	}
	close(release)
	if werr := <-writerDone; werr != nil {
		t.Fatalf("writer: %v", werr)
	}
	if err := dbB.Checkpoint(ctx); err != nil {
		t.Fatalf("Checkpoint after write = %v", err)
	}
}

func TestCloseWaitsForInFlightAndRejectsNewOps(t *testing.T) {
	ctx := context.Background()
	db := openTest(t, System)
	entered := make(chan struct{})
	release := make(chan struct{})
	readDone := make(chan error, 1)
	go func() {
		readDone <- db.Read(ctx, func(tx Tx) error {
			close(entered)
			<-release
			return nil
		})
	}()
	<-entered
	closeDone := make(chan error, 1)
	go func() { closeDone <- db.Close() }()
	select {
	case err := <-closeDone:
		t.Fatalf("Close returned while Read in flight: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	if err := <-readDone; err != nil {
		t.Fatalf("in-flight Read: %v", err)
	}
	if err := <-closeDone; err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := db.Read(ctx, func(Tx) error { return nil }); !errors.Is(err, ErrClosed) {
		t.Fatalf("Read after Close = %v, want ErrClosed", err)
	}
	if err := db.Write(ctx, func(Tx) error { return nil }); !errors.Is(err, ErrClosed) {
		t.Fatalf("Write after Close = %v, want ErrClosed", err)
	}
	if err := db.Checkpoint(ctx); !errors.Is(err, ErrClosed) {
		t.Fatalf("Checkpoint after Close = %v, want ErrClosed", err)
	}
}
