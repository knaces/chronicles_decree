package lore_test

import (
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

func TestCharacterNotesVariantDefaults(t *testing.T) {
	t.Parallel()
	canonical, entry, err := lore.NormalizeVariant(lore.VariantCharacterNotes, "notes", lore.Spec{
		Description: "{{self}} has a secret.",
	})
	if err != nil {
		t.Fatalf("NormalizeVariant: %v", err)
	}
	if canonical.Transient == nil || !*canonical.Transient ||
		canonical.IgnoreBudget == nil || *canonical.IgnoreBudget ||
		canonical.TurnType != lore.TurnAny {
		t.Fatalf("notes canonical defaults = %+v", canonical)
	}
	if len(canonical.Surfaces) != 1 || canonical.Surfaces[0] != "user" {
		t.Fatalf("notes surfaces = %v, want chat-only", canonical.Surfaces)
	}
	if canonical.Scope.Chat == nil || !*canonical.Scope.Chat ||
		canonical.Scope.ActiveParty == nil || *canonical.Scope.ActiveParty ||
		canonical.Scope.Instructions == nil || *canonical.Scope.Instructions ||
		canonical.Scope.Lorebooks == nil || *canonical.Scope.Lorebooks {
		t.Fatalf("notes scope = %+v", canonical.Scope)
	}
	if canonical.Match == nil || canonical.Match.Keyword == nil ||
		len(canonical.Match.Keyword.List) != 1 || canonical.Match.Keyword.List[0] != "{{self}}" ||
		canonical.Match.Keyword.Fuzzy == nil || !*canonical.Match.Keyword.Fuzzy {
		t.Fatalf("notes keyword default = %+v", canonical.Match)
	}
	entry.Home = lore.HomeCharacter
	entry.ID = "n"
	entry.Self = "Mira"
	entry.Character = "Mira"
	if !entry.Transient || len(entry.Keywords) != 1 || entry.Keywords[0] != "{{self}}" || !entry.Fuzzy {
		t.Fatalf("notes normalized = %+v", entry)
	}
	ctx := lore.Context{Chat: []lore.Turn{{Text: "Mira walks in.", Role: "user"}}}
	got := lore.EvaluateSurface([]lore.Entry{entry}, promptscope.User, ctx, fixed(0.99))
	if len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("notes self keyword on user surface = %+v", got)
	}
	for _, surface := range []promptscope.Surface{promptscope.Party, promptscope.Universe} {
		if got := lore.EvaluateSurface([]lore.Entry{entry}, surface, ctx, fixed(0.99)); len(got) != 0 {
			t.Fatalf("notes fired on %s surface: %+v", surface, got)
		}
	}
	// Active-party text mentioning the name is outside the chat-only scan scope.
	partyOnly := lore.Context{ActiveParty: "Mira waits by the gate."}
	if got := lore.EvaluateSurface([]lore.Entry{entry}, promptscope.User, partyOnly, fixed(0.99)); len(got) != 0 {
		t.Fatalf("notes scanned active party: %+v", got)
	}

	// Explicit overrides: non-transient, extra surfaces, custom keyword.
	notTransient := false
	canonical2, entry2, err := lore.NormalizeVariant(lore.VariantCharacterNotes, "notes", lore.Spec{
		Description: "Note.",
		Transient:   &notTransient,
		Surfaces:    []string{"user", "party"},
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"custom"}}},
	})
	if err != nil {
		t.Fatalf("override NormalizeVariant: %v", err)
	}
	if canonical2.Transient == nil || *canonical2.Transient ||
		len(canonical2.Surfaces) != 2 ||
		canonical2.Match == nil || canonical2.Match.Keyword == nil ||
		len(canonical2.Match.Keyword.List) != 1 || canonical2.Match.Keyword.List[0] != "custom" {
		t.Fatalf("notes canonical overrides = %+v", canonical2)
	}
	if entry2.Transient || !entry2.Surfaces.Includes(promptscope.Party) || len(entry2.Keywords) != 1 || entry2.Keywords[0] != "custom" {
		t.Fatalf("notes normalized overrides = %+v", entry2)
	}
	// Explicit empty keyword list disables the self-trigger default.
	empty := []string{}
	canonical3, entry3, err := lore.NormalizeVariant(lore.VariantCharacterNotes, "notes", lore.Spec{
		Description: "Note.", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: empty}},
	})
	if err != nil {
		t.Fatalf("empty keyword NormalizeVariant: %v", err)
	}
	if canonical3.Match == nil || canonical3.Match.Keyword == nil || len(canonical3.Match.Keyword.List) != 0 {
		t.Fatalf("explicit empty keyword list overwritten: %+v", canonical3.Match)
	}
	if len(entry3.Keywords) != 0 {
		t.Fatalf("entry keywords = %v, want none", entry3.Keywords)
	}
	// Blank descriptions are accepted for character blocks (callers omit them).
	canonical4, blank, err := lore.NormalizeVariant(lore.VariantCharacterNotes, "notes", lore.Spec{})
	if err != nil {
		t.Fatalf("blank description NormalizeVariant: %v", err)
	}
	if canonical4.Description != "" || blank.Description != "" {
		t.Fatalf("blank description kept text: spec=%q entry=%q", canonical4.Description, blank.Description)
	}
}
