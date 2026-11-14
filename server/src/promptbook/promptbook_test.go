package promptbook_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/promptbook"
	"chronicles-decree/server/src/storage"
)

func newManager(t *testing.T) *promptbook.Manager {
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
	return promptbook.New(store)
}

// TestUpsertValidation pins required name/text and trimming.
func TestUpsertValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	if _, err := m.Upsert(ctx, promptbook.Entry{Text: "x"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty name = %v, want ErrValidation", err)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "n"}); !errors.Is(err, apperr.ErrValidation) {
		t.Fatalf("empty text = %v, want ErrValidation", err)
	}
	entry, err := m.Upsert(ctx, promptbook.Entry{Name: "  style  ", Text: "  Write tersely.  "})
	if err != nil {
		t.Fatalf("Upsert: %v", err)
	}
	if entry.Name != "style" || entry.Text != "Write tersely." {
		t.Fatalf("not trimmed: %+v", entry)
	}
}

// TestManagerCRUD pins get/list/delete and the missing errors.
func TestManagerCRUD(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	if _, err := m.Get(ctx, "nope"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("get missing = %v, want ErrNotFound", err)
	}
	if err := m.Delete(ctx, "nope"); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("delete missing = %v, want ErrNotFound", err)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "a", Text: "A"}); err != nil {
		t.Fatalf("Upsert a: %v", err)
	}
	if _, err := m.Upsert(ctx, promptbook.Entry{Name: "b", Text: "B"}); err != nil {
		t.Fatalf("Upsert b: %v", err)
	}
	list, err := m.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("list = %+v", list)
	}
	if err := m.Delete(ctx, "a"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
}

// TestResolve pins reference order, dedupe, and dangling refs.
func TestResolve(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	for _, e := range []promptbook.Entry{
		{Name: "a", Text: "A text"},
		{Name: "b", Text: "B text"},
		{Name: "c", Text: "C text"},
	} {
		if _, err := m.Upsert(ctx, e); err != nil {
			t.Fatalf("Upsert %s: %v", e.Name, err)
		}
	}

	got, err := m.Resolve(ctx, []string{"b", "missing", "a", "b", " ", "c"})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	names := make([]string, len(got))
	for i, e := range got {
		names[i] = e.Name
	}
	want := []string{"b", "a", "c"}
	if len(names) != len(want) {
		t.Fatalf("resolved = %v, want %v", names, want)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Fatalf("resolved = %v, want %v", names, want)
		}
	}
}
