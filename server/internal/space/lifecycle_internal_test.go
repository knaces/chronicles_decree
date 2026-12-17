package space

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/storage"
)

func loadTestDefaults(t *testing.T) *defaults.Manager {
	t.Helper()
	d, err := defaults.Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	return d
}

func TestDeleteWithCommitOrdersFilesAfterCommit(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	m := NewManager(dataDir, loadTestDefaults(t), time.Now, Options{})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const acct = "acct-order"
	sp, release, err := m.BeginUse(ctx, acct)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	release()
	if sp == nil {
		t.Fatal("nil space")
	}
	// A failing commit leaves the account space files intact and makes it
	// reopenable.
	commitErr := errors.New("auth delete failed")
	err = m.DeleteWithCommit(ctx, acct, func() error { return commitErr })
	if !errors.Is(err, commitErr) {
		t.Fatalf("DeleteWithCommit commit failure = %v, want commit error", err)
	}
	if _, statErr := os.Stat(ProfileDir(dataDir, acct)); statErr != nil {
		t.Fatalf("files removed after commit failure: %v", statErr)
	}
	sp2, release2, err := m.BeginUse(ctx, acct)
	if err != nil {
		t.Fatalf("BeginUse after failed delete: %v", err)
	}
	release2()
	if sp2 == nil {
		t.Fatal("reopened space is nil")
	}
	if err := m.DeleteWithCommit(ctx, acct, func() error { return nil }); err != nil {
		t.Fatalf("DeleteWithCommit success: %v", err)
	}
	if _, statErr := os.Stat(ProfileDir(dataDir, acct)); !os.IsNotExist(statErr) {
		t.Fatalf("files remain after successful delete: %v", statErr)
	}
}

func TestJobPinBlocksDeleteAndSweep(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := time.Now
	m := NewManager(dataDir, loadTestDefaults(t), clk, Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	const acct = "acct-job"
	sp, release, err := m.BeginUse(ctx, acct)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	release()
	jobRelease, ok := sp.holdJob()
	if !ok {
		t.Fatal("holdJob refused open space")
	}
	if err := m.Delete(ctx, acct); !apperr.Is(err, apperr.CodeBusy) {
		t.Fatalf("Delete with active job pin = %v, want busy", err)
	}
	if _, err := os.Stat(ProfileDir(dataDir, acct)); err != nil {
		t.Fatalf("busy delete removed files: %v", err)
	}
	// Idle sweep skips job-pinned spaces (force lastUsed past TTL).
	m.mu.Lock()
	m.spaces[acct].lastUsed = clk().Add(-2 * time.Hour)
	m.mu.Unlock()
	sp2, release2, err := m.BeginUse(ctx, acct)
	if err != nil {
		t.Fatalf("BeginUse while job pinned: %v", err)
	}
	if sp2 != sp {
		t.Fatal("job-pinned space was swept")
	}
	release2()
	jobRelease()
	jobRelease() // idempotent
	if err := m.DeleteWithCommit(ctx, acct, nil); err != nil {
		t.Fatalf("Delete after job release: %v", err)
	}
}

func TestDeleteRefusesWhenSpaceCloseFailsWithoutRemovingFiles(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	m := NewManager(dataDir, loadTestDefaults(t), time.Now, Options{})
	t.Cleanup(func() { _ = m.Close(ctx) })
	const acct = "acct-close-fail"
	dir := ProfileDir(dataDir, acct)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	db, err := storage.Open(ctx, ProfileDBPath(dataDir, acct), storage.Profile)
	if err != nil {
		t.Fatalf("open profile db: %v", err)
	}
	// Make this handle's WAL checkpoint fail immediately on lock contention.
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `PRAGMA busy_timeout = 0`)
		return err
	}); err != nil {
		t.Fatalf("set busy_timeout: %v", err)
	}
	other, err := storage.Open(ctx, ProfileDBPath(dataDir, acct), storage.Profile)
	if err != nil {
		t.Fatalf("open other db: %v", err)
	}
	defer other.Close()
	if err := other.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO profile_config (id, data_json, revision, created_at, updated_at) VALUES (1, '{}', 1, 1, 1)`)
		return err
	}); err != nil && !errors.Is(err, storage.ErrConstraint) {
		t.Fatalf("seed other write: %v", err)
	}
	entered := make(chan struct{})
	release := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		done <- other.Write(ctx, func(tx storage.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE profile_config SET revision = revision + 1 WHERE id = 1`)
			close(entered)
			if err != nil {
				return err
			}
			<-release
			return nil
		})
	}()
	<-entered
	m.mu.Lock()
	m.spaces[acct] = &spaceEntry{space: &Space{AccountID: acct, DB: db}, lastUsed: time.Now()}
	m.mu.Unlock()
	commitCalled := false
	err = m.DeleteWithCommit(ctx, acct, func() error {
		commitCalled = true
		return nil
	})
	close(release)
	<-done
	if err == nil {
		t.Fatal("DeleteWithCommit succeeded despite close failure")
	}
	if commitCalled {
		t.Fatal("commit ran after close failure")
	}
	if _, statErr := os.Stat(dir); statErr != nil {
		t.Fatalf("files removed after close failure: %v", statErr)
	}
}
