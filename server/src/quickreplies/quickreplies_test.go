package quickreplies_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/quickreplies"
	"chronicles-decree/server/src/storage"
)

func newManager(t *testing.T) *quickreplies.Manager {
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
	return quickreplies.New(store)
}

// TestUpsertNormalizes pins shortcut normalization, validation, and
// display ordering.
func TestUpsertNormalizes(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	first, err := m.Upsert(ctx, quickreplies.QuickReply{
		Name: "  Greet  ", Text: " Hello {{user}}. ", Shortcut: "hi", Category: " social ",
	})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if first.Name != "Greet" || first.Text != "Hello {{user}}." ||
		first.Shortcut != "/hi" || first.Category != "social" {
		t.Fatalf("normalized = %+v", first)
	}

	second, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "OOC", Text: "(OOC)"})
	if err != nil {
		t.Fatalf("Upsert second: %v", err)
	}
	if !(second.Position > first.Position) {
		t.Fatalf("positions = %v then %v", first.Position, second.Position)
	}

	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "", Text: "x"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty name = %v", err)
	}
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "blank", Text: "   "}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty text = %v", err)
	}
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "img", Text: "x", Shortcut: "image"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("reserved shortcut = %v", err)
	}
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "img2", Text: "x", Shortcut: "img"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("reserved /img shortcut = %v", err)
	}
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "spaced", Text: "x", Shortcut: "/two words"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("spaced shortcut = %v", err)
	}
}

// TestShortcutCollision pins case-insensitive uniqueness across entries.
func TestShortcutCollision(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "a", Text: "A", Shortcut: "/hi"}); err != nil {
		t.Fatalf("Upsert a: %v", err)
	}
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "b", Text: "B", Shortcut: "/HI"}); !errors.Is(err, storage.ErrInUse) {
		t.Fatalf("collision = %v, want ErrInUse", err)
	}
	// Updating the same entry keeps its own shortcut.
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "a", Text: "A2", Shortcut: "/hi"}); err != nil {
		t.Fatalf("self update: %v", err)
	}
}

// TestReorder pins stale-safe ordering: unlisted entries keep their order
// and unknown names are ignored.
func TestReorder(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	for _, name := range []string{"a", "b", "c"} {
		if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: name, Text: name}); err != nil {
			t.Fatalf("Upsert %s: %v", name, err)
		}
	}
	ordered, err := m.Reorder(ctx, []string{"c", "missing", "a", "c"})
	if err != nil {
		t.Fatalf("Reorder: %v", err)
	}
	got := []string{}
	for _, item := range ordered {
		got = append(got, item.Name)
	}
	want := []string{"c", "a", "b"}
	if len(got) != len(want) {
		t.Fatalf("order = %v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
}

// TestDelete pins removal and 404 passthrough.
func TestDelete(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	if _, err := m.Upsert(ctx, quickreplies.QuickReply{Name: "x", Text: "X"}); err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if err := m.Delete(ctx, "x"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if _, err := m.Get(ctx, "x"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("Get deleted = %v", err)
	}
	if err := m.Delete(ctx, "x"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("double delete = %v", err)
	}
}
