package user_test

import (
	"context"
	"testing"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

func newStack(t *testing.T) (*user.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("storage close: %v", err)
		}
	})
	return user.New(store), store
}

// TestProfileRoundTrip pins update -> get with config JSON.
func TestProfileRoundTrip(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	ctx := context.Background()

	// First boot: empty profile, no error.
	empty, err := m.Get(ctx)
	if err != nil {
		t.Fatalf("Get (empty): %v", err)
	}
	if empty.Name != "" {
		t.Fatalf("empty profile name = %q", empty.Name)
	}

	updated, err := m.Update(ctx, user.Profile{
		Name: "  Knace  ",
		Note: "meta only",
		Config: map[string]any{
			"promptbook": []any{"core-style"},
		},
	})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Name != "Knace" {
		t.Fatalf("name not trimmed: %q", updated.Name)
	}
	if updated.Config["promptbook"] == nil {
		t.Fatalf("config lost: %+v", updated.Config)
	}

	got, err := m.Get(ctx)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got.Name != "Knace" || got.Note != "meta only" {
		t.Fatalf("round-trip wrong: %+v", got)
	}
	if refs, ok := got.Config["promptbook"].([]any); !ok || len(refs) != 1 {
		t.Fatalf("config round-trip wrong: %#v", got.Config)
	}
}

// TestUpdateValidation pins the name requirement.
func TestUpdateValidation(t *testing.T) {
	t.Parallel()
	m, _ := newStack(t)
	if _, err := m.Update(context.Background(), user.Profile{Name: "   "}); err == nil {
		t.Fatal("empty name should fail")
	}
}
