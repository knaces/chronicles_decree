package character_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/lorebooks"
)

// TestCharacterLorebookFields pins the specialized-lorebook sheet: defaults
// for the description/notes entries, persona, and optional entries.
func TestCharacterLorebookFields(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	saved, err := m.Create(ctx, character.Character{
		Name:        "Mira",
		Persona:     true,
		Description: character.Entry{Content: "A scout."},
		Notes:       character.Entry{Content: "Her old scar aches."},
		Entries: map[string]lorebooks.Spec{
			"scar": {
				Description: "The scar is a map of the northern pass.",
				Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"scar"}}},
			},
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !saved.Persona || saved.Notes.Content != "Her old scar aches." {
		t.Fatalf("saved = %+v", saved)
	}
	desc := saved.Description
	if desc.Enabled == nil || !*desc.Enabled || desc.OnTurnCount == nil || *desc.OnTurnCount != 1 {
		t.Fatalf("description defaults = %+v", desc)
	}
	if desc.Transient != nil {
		t.Fatalf("description should not be transient: %+v", desc)
	}
	if desc.Keyword == nil || desc.Keyword.Fuzzy == nil || *desc.Keyword.Fuzzy {
		t.Fatalf("description keyword = %+v", desc.Keyword)
	}
	if desc.Scope == nil || desc.Scope.Chat == nil || !*desc.Scope.Chat ||
		desc.Scope.ActiveParty == nil || !*desc.Scope.ActiveParty {
		t.Fatalf("description scope = %+v", desc.Scope)
	}
	notes := saved.Notes
	if notes.Transient == nil || !*notes.Transient || notes.Keyword == nil {
		t.Fatalf("notes defaults = %+v", notes)
	}
	if got := notes.Keyword.List; len(got) != 1 || got[0] != "{{self}}" || notes.Keyword.Fuzzy == nil || !*notes.Keyword.Fuzzy {
		t.Fatalf("notes keywords = %+v", notes.Keyword)
	}
	if notes.Scope == nil || notes.Scope.Chat == nil || !*notes.Scope.Chat ||
		notes.Scope.ActiveParty == nil || *notes.Scope.ActiveParty {
		t.Fatalf("notes scope = %+v", notes.Scope)
	}
	if saved.Entries["scar"].Description == "" {
		t.Fatalf("entries = %+v", saved.Entries)
	}

	transient := true
	saved.Notes = character.Entry{Content: "A newer note."}
	saved.Persona = false
	saved.Description.Transient = &transient
	updated, err := m.Update(ctx, saved)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Notes.Content != "A newer note." || updated.Persona ||
		updated.Description.Transient == nil || !*updated.Description.Transient {
		t.Fatalf("updated = %+v", updated)
	}

	names := character.RenderPartyNames([]character.Participant{
		{Character: updated},
		{Character: character.Character{Name: "Blank"}},
	})
	if !strings.Contains(names, "- Mira") || !strings.Contains(names, "- Blank") {
		t.Fatalf("names = %q", names)
	}
	if strings.Contains(names, "A newer note.") || strings.Contains(names, "A scout.") {
		t.Fatalf("names leaked content: %q", names)
	}
}

// TestNormalizeEntries pins the shared extra-lore contract used by library
// sheets and universe character cards: trimmed keys, a keyword block, a
// required description, and the trigger check.
func TestNormalizeEntries(t *testing.T) {
	t.Parallel()
	entries := map[string]lorebooks.Spec{
		"  scar  ": {Description: "The scar is a map."},
	}
	if err := character.NormalizeEntries(entries); err != nil {
		t.Fatalf("NormalizeEntries: %v", err)
	}
	spec, ok := entries["scar"]
	if !ok || spec.Match == nil || spec.Match.Keyword == nil || spec.Description != "The scar is a map." {
		t.Fatalf("entries = %+v", entries)
	}
	if _, stale := entries["  scar  "]; stale {
		t.Fatalf("untrimmed key kept: %+v", entries)
	}
	if err := character.NormalizeEntries(map[string]lorebooks.Spec{"": {Description: "x"}}); err == nil {
		t.Fatal("empty name accepted")
	}
	if err := character.NormalizeEntries(map[string]lorebooks.Spec{"x": {}}); err == nil {
		t.Fatal("missing description accepted")
	}
}
