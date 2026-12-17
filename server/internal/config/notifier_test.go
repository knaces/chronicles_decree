package config_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/storage"
)

func TestProfileConfigNotifierPostCommit(t *testing.T) {
	ctx := context.Background()
	db := openDB(t, storage.Profile)
	pc := config.NewProfileConfig(db, fixedClock, profileSchema())

	// Nil notifier is safe.
	if _, err := pc.Patch(ctx, 0, map[string]any{"generation.temperature": 0.7}, nil); err != nil {
		t.Fatalf("Patch without notifier: %v", err)
	}

	notified := 0
	pc.SetNotifier(func() {
		notified++
		// The callback runs after commit, so a read re-enters cleanly and sees
		// committed state.
		snap, err := pc.Get(ctx)
		if err != nil {
			t.Errorf("notifier re-entrant read: %v", err)
			return
		}
		if notified == 1 {
			if v, _ := config.GetPath(snap.Values, "generation.api_slots"); v != float64(4) {
				t.Errorf("notifier saw uncommitted api_slots = %v, want 4", v)
			}
		}
	})
	snap, err := pc.Patch(ctx, 1, map[string]any{"generation.api_slots": 4}, nil)
	if err != nil {
		t.Fatalf("Patch: %v", err)
	}
	if notified != 1 {
		t.Fatalf("notified after Patch = %d, want 1", notified)
	}

	// Validation and CAS failures never notify.
	if _, err := pc.Patch(ctx, snap.Revision, map[string]any{"generation.api_slots": 0}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid Patch err = %v, want validation", err)
	}
	if _, err := pc.Patch(ctx, snap.Revision+5, map[string]any{"generation.api_slots": 5}, nil); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale Patch err = %v, want conflict", err)
	}
	if notified != 1 {
		t.Fatalf("failed Patch notified: %d", notified)
	}

	// Clear-only patch notifies once.
	if _, err := pc.Patch(ctx, snap.Revision, nil, []string{"generation.api_slots"}); err != nil {
		t.Fatalf("clear Patch: %v", err)
	}
	if notified != 2 {
		t.Fatalf("notified after clear Patch = %d, want 2", notified)
	}

	// Read-only calls never notify.
	if _, err := pc.Get(ctx); err != nil {
		t.Fatalf("Get: %v", err)
	}
	if notified != 2 {
		t.Fatalf("Get notified: %d", notified)
	}
}
