package lore_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

func TestCharacterDescriptionVariantDefaults(t *testing.T) {
	t.Parallel()
	canonical, entry, err := lore.NormalizeVariant(lore.VariantCharacterDescription, "description", lore.Spec{
		Description: "{{self}} is a scout.",
	})
	if err != nil {
		t.Fatalf("NormalizeVariant: %v", err)
	}
	if canonical.Enabled == nil || !*canonical.Enabled ||
		canonical.Transient == nil || *canonical.Transient ||
		canonical.IgnoreBudget == nil || *canonical.IgnoreBudget ||
		canonical.TurnType != lore.TurnAny {
		t.Fatalf("description canonical defaults = %+v", canonical)
	}
	if len(canonical.Surfaces) != 2 || canonical.Surfaces[0] != "user" || canonical.Surfaces[1] != "party" {
		t.Fatalf("description surfaces = %v, want user+party", canonical.Surfaces)
	}
	if !entry.Enabled || entry.Transient || entry.IgnoreBudget ||
		!entry.Surfaces.Includes(promptscope.User) || !entry.Surfaces.Includes(promptscope.Party) ||
		entry.Surfaces.Includes(promptscope.Universe) {
		t.Fatalf("description normalized = %+v surfaces=%v", entry, entry.Surfaces)
	}
	if !entry.Scope.Chat || !entry.Scope.ActiveParty || entry.Scope.Instructions || entry.Scope.Lorebooks {
		t.Fatalf("description scope = %+v", entry.Scope)
	}
	// No configured trigger method: always-on.
	if len(lore.Evaluate([]lore.Entry{entry}, lore.Context{}, fixed(0.99))) != 1 {
		t.Fatal("description default should be always-on")
	}
	// Surfaces keep it out of the universe surface.
	if got := lore.EvaluateSurface([]lore.Entry{entry}, promptscope.Universe, lore.Context{}, fixed(0.5)); len(got) != 0 {
		t.Fatalf("description fired on universe surface: %+v", got)
	}

	// Explicit advanced overrides win over variant defaults.
	disabled := false
	transient := true
	canonical2, entry2, err := lore.NormalizeVariant(lore.VariantCharacterDescription, "description", lore.Spec{
		Description: "Override.",
		Enabled:     &disabled,
		Transient:   &transient,
		Surfaces:    []string{"universe"},
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	if err != nil {
		t.Fatalf("override NormalizeVariant: %v", err)
	}
	if canonical2.Enabled == nil || *canonical2.Enabled ||
		canonical2.Transient == nil || !*canonical2.Transient ||
		len(canonical2.Surfaces) != 1 || canonical2.Surfaces[0] != "universe" {
		t.Fatalf("description canonical overrides = %+v", canonical2)
	}
	if entry2.Enabled || !entry2.Transient || !entry2.Surfaces.Equal(promptscope.Set{promptscope.Universe}) {
		t.Fatalf("description normalized overrides = %+v surfaces=%v", entry2, entry2.Surfaces)
	}
}

// "self" stands alone, keeps the entry out of every surface but the party's, and
// puts it behind the text the calls of a party share.
func TestSurfaceSelf(t *testing.T) {
	t.Parallel()
	raw, err := lore.NormalizeSpecJSON("secret", []byte(`{"description":"x","surfaces":["Self"]}`))
	if err != nil || !strings.Contains(string(raw), `"surfaces":["self"]`) {
		t.Fatalf("stored = %s, %v", raw, err)
	}
	entry, err := lore.Normalize("secret", lore.Spec{Description: "x", Surfaces: []string{"self"}})
	if err != nil || !entry.Private || !entry.Transient || !entry.Surfaces.Equal(promptscope.Set{promptscope.Party}) {
		t.Fatalf("entry = %+v, %v", entry, err)
	}
	if _, err := lore.Normalize("secret", lore.Spec{Description: "x", Surfaces: []string{"self", "user"}}); err == nil {
		t.Fatal("self was accepted beside another surface")
	}
}
