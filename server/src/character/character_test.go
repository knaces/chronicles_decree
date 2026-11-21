package character_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/storage"
)

func newManager(t *testing.T) *character.Manager {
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
	m := character.New(store)
	m.SetClock(fixedClock())
	return m
}

// TestCharacterCreatedDateAndDuplicateMessage pins the derived creation date
// and the conflict text that points at it.
func TestCharacterCreatedDateAndDuplicateMessage(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	mira, err := m.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if mira.Created != "2026-11-15" {
		t.Fatalf("created = %q", mira.Created)
	}
	_, err = m.Create(ctx, character.Character{Name: "Mira"})
	if !errors.Is(err, storage.ErrInUse) || !strings.Contains(err.Error(), "created 2026-11-15") {
		t.Fatalf("duplicate error = %v", err)
	}
}

// TestCreateUpdateValidation pins name requirements and uniqueness.
func TestCreateUpdateValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	if _, err := m.Create(ctx, character.Character{Description: character.Entry{Content: "no name"}}); err == nil {
		t.Fatal("missing name should fail")
	}
	mira, err := m.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := m.Create(ctx, character.Character{Name: "Mira"}); !errors.Is(err, storage.ErrInUse) {
		t.Fatalf("duplicate name = %v, want ErrInUse", err)
	}

	jax, err := m.Create(ctx, character.Character{Name: "Jax"})
	if err != nil {
		t.Fatalf("Create Jax: %v", err)
	}
	// Renaming onto an existing name is rejected.
	jax.Name = "Mira"
	if _, err := m.Update(ctx, jax); !errors.Is(err, storage.ErrInUse) {
		t.Fatalf("rename collision = %v, want ErrInUse", err)
	}
	// Normal update works and preserves id.
	jax.Name = "Jax Two"
	updated, err := m.Update(ctx, jax)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.ID != jax.ID || updated.Name != testCode+"_Jax Two" {
		t.Fatalf("updated = %+v", updated)
	}
	// Missing id -> ErrNotFound.
	jax.ID = 999
	if _, err := m.Update(ctx, jax); !errors.Is(err, storage.ErrNotFound) {
		t.Fatalf("update missing = %v", err)
	}
	// mira is still there.
	if _, err := m.Get(ctx, mira.ID); err != nil {
		t.Fatalf("Get: %v", err)
	}
}

// TestImport pins idempotent universe-card activation + name collisions.
func TestImport(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	card := character.Character{Name: "Knight", Description: character.Entry{Content: "Oathbound."}}
	first, err := m.Import(ctx, "universe:CYOA", "knight", card)
	if err != nil {
		t.Fatalf("Import: %v", err)
	}
	if first.Source != "universe:CYOA" || first.SourceKey != "knight" {
		t.Fatalf("source = %+v", first)
	}

	// Re-import updates in place (same id).
	card.Description = character.Entry{Content: "Oathbound and silent."}
	second, err := m.Import(ctx, "universe:CYOA", "knight", card)
	if err != nil {
		t.Fatalf("re-import: %v", err)
	}
	if second.ID != first.ID || second.Description.Content != "Oathbound and silent." {
		t.Fatalf("re-import = %+v (first %+v)", second, first)
	}

	// A different source importing the same name collides.
	if _, err := m.Import(ctx, "universe:OTHER", "knight2", card); !errors.Is(err, storage.ErrInUse) {
		t.Fatalf("name collision = %v, want ErrInUse", err)
	}
	if _, err := m.Import(ctx, "", "x", card); err == nil {
		t.Fatal("empty source should fail")
	}

	// An app-authored card arrives with its own identity code; importing it
	// keeps that code instead of stamping today's.
	authored, err := m.Import(ctx, "universe:CYOA", "mira", character.Character{
		Name: testCode + "_Mira", Description: character.Entry{Content: "Scout."},
	})
	if err != nil {
		t.Fatalf("authored import: %v", err)
	}
	if want := testCode + "_Mira"; authored.Name != want {
		t.Fatalf("authored name = %q, want %q", authored.Name, want)
	}
	// A second card with the same display but a different slot imports as its
	// own identity instead of colliding.
	sibling, err := m.Import(ctx, "universe:CYOA", "mira2", character.Character{
		Name: testCode + "0_Mira", Description: character.Entry{Content: "Scout two."},
	})
	if err != nil {
		t.Fatalf("sibling import: %v", err)
	}
	if want := testCode + "0_Mira"; sibling.Name != want {
		t.Fatalf("sibling name = %q, want %q", sibling.Name, want)
	}
}

// TestResolveAndRender pins defaults resolution and the party block.
func TestResolveAndRender(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	mira, err := m.Create(ctx, character.Character{
		Name: "Mira", Description: character.Entry{Content: "A scout."},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}

	got, err := m.Resolve(ctx, []string{mira.Name, "missing", " " + mira.Name + " "})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if len(got) != 1 || got[0].ID != mira.ID {
		t.Fatalf("resolved = %+v", got)
	}

	text := character.RenderParty([]character.Participant{
		{Character: got[0]},
		{Character: character.Character{Name: "Empty"}}, // no prompt text
	})
	for _, want := range []string{"# Party", "## Mira", "A scout."} {
		if !strings.Contains(text, want) {
			t.Fatalf("render missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "## Empty") {
		t.Fatalf("empty sheet rendered:\n%s", text)
	}
	if character.RenderParty(nil) != "" {
		t.Fatal("empty party should render nothing")
	}
}
