package seed_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/seed"
)

func TestSeedWritesNotifyAfterCommit(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	notified := 0
	e.pc.SetNotifier(func() { notified++ })

	applied, err := e.m.ApplyMissing(ctx)
	if err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	if len(applied) == 0 {
		t.Fatal("ApplyMissing applied nothing")
	}
	if notified != 3 {
		t.Fatalf("ApplyMissing notifications = %d, want 3 committed unit writes", notified)
	}

	// Idempotent re-run commits nothing and does not notify.
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing second: %v", err)
	}
	if notified != 3 {
		t.Fatalf("idempotent ApplyMissing notified: %d", notified)
	}

	// Unknown reimport fails validation and does not notify.
	if _, err := e.m.Reimport(ctx, []string{"missing"}, nil); err == nil {
		t.Fatal("Reimport unknown unit succeeded")
	}
	if notified != 3 {
		t.Fatalf("failed Reimport notified: %d", notified)
	}

	// Successful reimport notifies once after its transaction commits.
	if _, err := e.m.Reimport(ctx, nil, []string{"generation.temperature"}); err != nil {
		t.Fatalf("Reimport leaf: %v", err)
	}
	if notified != 4 {
		t.Fatalf("Reimport notifications = %d, want 4", notified)
	}

	// ResetProfile notifies after the clear and after each changed seed unit.
	beforeReset := notified
	if err := e.m.ResetProfile(ctx, seed.ResetOptions{DropConnections: true, DropSecrets: true}); err != nil {
		t.Fatalf("ResetProfile: %v", err)
	}
	if notified <= beforeReset {
		t.Fatalf("ResetProfile notified no changes: %d", notified)
	}
}

func TestProfilePatchNotifiesSeedManager(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	if _, err := e.m.ApplyMissing(ctx); err != nil {
		t.Fatalf("ApplyMissing: %v", err)
	}
	notified := 0
	e.pc.SetNotifier(func() { notified++ })
	snap, err := e.pc.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if _, err := e.pc.Patch(ctx, snap.Revision, map[string]any{"generation.temperature": 1.1}, nil); err != nil {
		t.Fatalf("Patch: %v", err)
	}
	if notified != 1 {
		t.Fatalf("Patch notifications = %d, want 1", notified)
	}
}
