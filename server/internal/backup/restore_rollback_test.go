package backup

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Recreate the journal and database just before the done marker is published.
func TestRestoreInterruptedAfterSessionReset(t *testing.T) {
	ctx := context.Background()
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	created, err := m.Create(ctx)
	check(err)
	_, err = m.StageRestore(ctx, created.Name)
	check(err)
	check(f.systemDB.Close())
	state := RestoreState{Stage: stagingName, Old: ".restore-old-1", Phase: restorePhaseVerifying,
		MovedOld: []string{systemFile}, MovedNew: []string{systemFile}}
	live := filepath.Join(f.dataDir, systemFile)
	before := readFileString(t, live)
	check(os.Mkdir(filepath.Join(f.dataDir, state.Old), 0o755))
	check(os.Rename(live, filepath.Join(f.dataDir, state.Old, systemFile)))
	check(os.Rename(filepath.Join(f.dataDir, stagingName, systemFile), live))
	check(writeRestoreState(f.dataDir, state))
	check(endRestoredSessions(ctx, f.dataDir))
	err = ApplyPending(ctx, f.dataDir)
	if err == nil || !strings.Contains(err.Error(), "stage again") {
		t.Errorf("late rollback = %v, want instructions to stage again", err)
	}
	check(ApplyPending(ctx, f.dataDir))
	if readFileString(t, live) != before {
		t.Fatal("live database changed")
	}
}

// ctxUntilVerify is canceled once the swap is done and being checked.
type ctxUntilVerify struct {
	context.Context
	journal string
}

func (c ctxUntilVerify) Err() error {
	raw, _ := os.ReadFile(c.journal)
	if strings.Contains(string(raw), restorePhaseVerifying) {
		return context.Canceled
	}
	return nil
}

func (c ctxUntilVerify) Done() <-chan struct{} {
	done := make(chan struct{})
	if c.Err() != nil {
		close(done)
	}
	return done
}

// A swap whose check fails is undone: the server may go on with the old data,
// and the next start tries again.
func TestFailedCheckRollsBackAndCanBeRetried(t *testing.T) {
	f := newFixture(t)
	m := newTestManager(f.dataDir, f.systemDB, nil, Options{})
	created, err := m.Create(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.StageRestore(context.Background(), created.Name); err != nil {
		t.Fatal(err)
	}
	note := filepath.Join(f.dataDir, "shared", "note.txt")
	saved := readFileString(t, note)
	if err := os.WriteFile(note, []byte("newer"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := f.systemDB.Close(); err != nil {
		t.Fatal(err)
	}

	ctx := ctxUntilVerify{context.Background(), restoreStatePath(f.dataDir)}
	if err := ApplyPending(ctx, f.dataDir); err == nil || !strings.Contains(err.Error(), "rolled back") {
		t.Fatalf("ApplyPending = %v, want a rolled-back error", err)
	}
	if !LiveDataIntact(f.dataDir) || readFileString(t, note) != "newer" {
		t.Fatalf("live data after rollback: intact=%v note=%q", LiveDataIntact(f.dataDir), readFileString(t, note))
	}
	if err := ApplyPending(context.Background(), f.dataDir); err != nil {
		t.Fatalf("second ApplyPending: %v", err)
	}
	if got := readFileString(t, note); got != saved {
		t.Fatalf("note after restore = %q, want %q", got, saved)
	}
}
