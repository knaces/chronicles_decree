package quickreply_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/storage"
)

var testNow = time.Date(2026, 11, 15, 12, 0, 0, 0, time.UTC)

func newManager(t *testing.T, hooks quickreply.Hooks) *quickreply.Manager {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return quickreply.New(db, func() time.Time { return testNow }, hooks)
}

func TestQuickReplyCRUDShortcutsReorder(t *testing.T) {
	t.Parallel()
	m := newManager(t, quickreply.Hooks{})
	ctx := context.Background()

	first, err := m.Create(ctx, quickreply.Input{Name: " Greet ", Text: " Hello ", Shortcut: "HI", Category: " social "})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if first.Name != "7L7_Greet" || first.DisplayName != "Greet" || first.Text != "Hello" || first.Shortcut != "/hi" || first.Category != "social" || first.Position != 0 || first.Version != "1.0" || first.Tags == nil {
		t.Fatalf("first = %+v", first)
	}
	second, err := m.Create(ctx, quickreply.Input{Name: "OOC", Text: "(OOC)"})
	if err != nil || second.Position != 1 || second.Shortcut != "" {
		t.Fatalf("second = %+v, %v", second, err)
	}
	// Empty shortcuts allowed on many entries; non-empty unique case-insensitively.
	if _, err := m.Create(ctx, quickreply.Input{Name: "Third", Text: "T"}); err != nil {
		t.Fatalf("third empty shortcut: %v", err)
	}
	if _, err := m.Create(ctx, quickreply.Input{Name: "Dup", Text: "D", Shortcut: "/HI"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("shortcut collision = %v", err)
	}
	slot, err := m.Create(ctx, quickreply.Input{Name: "Greet", Text: "Dup"})
	if err != nil || slot.Name != "7L70_Greet" || slot.DisplayName != "Greet" {
		t.Fatalf("slot quick reply = %+v, %v", slot, err)
	}
	if err := m.Delete(ctx, slot.ID, 1); err != nil {
		t.Fatalf("delete slot quick reply: %v", err)
	}
	for i, in := range []quickreply.Input{
		{Name: "", Text: "x"},
		{Name: "7L7_Bad", Text: "x"},
		{Name: "n", Text: " "},
		{Name: "n", Text: "x", Shortcut: "/two words"},
		{Name: "n", Text: "x", Shortcut: "/"},
		{Name: "n", Text: "x", Shortcut: "/db"},
		{Name: "n", Text: "x", Shortcut: "/store"},
		{Name: "n", Text: "x", Shortcut: "/bad!"},
	} {
		if _, err := m.Create(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("bad[%d] = %v", i, err)
		}
	}
	// The default nil hook rejects every built-in reserved name and alias.
	for _, shortcut := range []string{"/db", "/store", "/img", "/lastreply"} {
		if _, err := m.Create(ctx, quickreply.Input{Name: "Reserved " + shortcut, Text: "x", Shortcut: shortcut}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("default registry shortcut %q = %v; want validation", shortcut, err)
		}
	}

	// Update preserves position, CAS, and can clear/change shortcut.
	updated, err := m.Update(ctx, first.ID, 1, quickreply.Input{Name: "Greet 2", Text: "Hello!", Shortcut: "/yo", Category: "meta"})
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Name != "7L7_Greet 2" || updated.DisplayName != "Greet 2" || updated.Shortcut != "/yo" || updated.Position != first.Position || updated.Revision != 2 {
		t.Fatalf("updated = %+v", updated)
	}
	if _, err := m.Update(ctx, first.ID, 1, quickreply.Input{Name: "X", Text: "x"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update = %v", err)
	}
	if _, err := m.Update(ctx, second.ID, 1, quickreply.Input{Name: "OOC", Text: "x", Shortcut: "/YO"}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("update shortcut collision = %v", err)
	}
	if updated, err := m.Update(ctx, first.ID, 2, quickreply.Input{Name: "Greet 2", Text: "Hello!"}); err != nil || updated.Shortcut != "" {
		t.Fatalf("clear shortcut = %+v, %v", updated, err)
	}

	// List order is position then name.
	list, err := m.List(ctx)
	if err != nil || len(list) != 3 || list[0].Name != "7L7_Greet 2" || list[1].Name != "7L7_OOC" || list[2].Name != "7L7_Third" {
		t.Fatalf("List = %+v, %v", list, err)
	}
	// Reorder: listed first in order, unlisted keep relative order after.
	reordered, err := m.Reorder(ctx, []string{list[2].ID, "missing", list[0].ID, list[2].ID})
	if err != nil {
		t.Fatalf("Reorder: %v", err)
	}
	got := []string{}
	for _, q := range reordered {
		got = append(got, q.Name)
	}
	want := []string{"7L7_Third", "7L7_Greet 2", "7L7_OOC"}
	for i := range want {
		if len(got) != len(want) || got[i] != want[i] {
			t.Fatalf("reorder = %v, want %v", got, want)
		}
	}
	if reordered[0].Position != 0 || reordered[1].Position != 1 || reordered[2].Position != 2 {
		t.Fatalf("positions = %+v", reordered)
	}

	// Delete CAS (use the post-reorder revision for the unlisted entry).
	var ooc quickreply.QuickReply
	for _, q := range reordered {
		if q.DisplayName == "OOC" {
			ooc = q
		}
	}
	if err := m.Delete(ctx, ooc.ID, ooc.Revision+5); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete = %v", err)
	}
	if err := m.Delete(ctx, ooc.ID, ooc.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Get(ctx, second.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get deleted = %v", err)
	}
}

func TestQuickReplyHookAndNotifier(t *testing.T) {
	t.Parallel()
	m := newManager(t, quickreply.Hooks{
		ValidateShortcut: func(shortcut string) error {
			if shortcut == "/reserved" {
				return apperr.Validation("shortcut is a reserved command name", shortcut)
			}
			return nil
		},
	})
	ctx := context.Background()
	if _, err := m.Create(ctx, quickreply.Input{Name: "r", Text: "x", Shortcut: "/reserved"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("hook reserved = %v", err)
	}
	var changes []string
	m.SetNotifier(func(kind, id string) { changes = append(changes, kind+":"+id) })
	q, err := m.Create(ctx, quickreply.Input{Name: "Ok", Text: "x", Shortcut: "/ok"})
	if err != nil {
		t.Fatal(err)
	}
	if len(changes) != 1 || changes[0] != "quick_reply:"+q.ID {
		t.Fatalf("changes = %v", changes)
	}
	// Empty shortcut bypasses validation hook.
	if _, err := m.Create(ctx, quickreply.Input{Name: "NoShortcut", Text: "x"}); err != nil {
		t.Fatalf("empty shortcut = %v", err)
	}
}

func TestQuickReplyRegistryShortcutCollision(t *testing.T) {
	t.Parallel()
	registry := commands.NewRegistry()
	if err := registry.Register(commands.Command{
		Name:    "custom",
		Aliases: []string{"c1"},
		Handler: func(context.Context, commands.Invocation) (commands.Result, error) {
			return commands.Result{}, nil
		},
	}); err != nil {
		t.Fatalf("Register custom: %v", err)
	}
	m := newManager(t, quickreply.Hooks{ValidateShortcut: registry.ValidateShortcut})
	ctx := context.Background()
	for _, shortcut := range []string{"/custom", "/c1", "/store", "/db"} {
		if _, err := m.Create(ctx, quickreply.Input{
			Name: "Blocked " + shortcut, Text: "x", Shortcut: shortcut,
		}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("registry collision shortcut %q = %v; want validation", shortcut, err)
		}
	}
	created, err := m.Create(ctx, quickreply.Input{Name: "Free", Text: "x", Shortcut: "/free"})
	if err != nil || created.Shortcut != "/free" {
		t.Fatalf("custom registry free shortcut = %+v, %v", created, err)
	}
}

func TestQuickReplyUpdateRejectsTypedDateCodePrefix(t *testing.T) {
	t.Parallel()
	m := newManager(t, quickreply.Hooks{})
	ctx := context.Background()
	created, err := m.Create(ctx, quickreply.Input{Name: "Plain", Text: "x"})
	if err != nil {
		t.Fatal(err)
	}
	_, err = m.Update(ctx, created.ID, created.Revision, quickreply.Input{Name: "7K1_Typed", Text: "x"})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("typed prefix err = %v, want validation", err)
	}
	echoed, err := m.Update(ctx, created.ID, created.Revision, quickreply.Input{Name: created.Name, Text: "x"})
	if err != nil || echoed.Name != created.Name {
		t.Fatalf("canonical echo = %+v, %v", echoed, err)
	}
}
