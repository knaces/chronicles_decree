package character_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/lorebooks"
)

// TestCharacterLorebookFields pins the specialized-lorebook sheet: defaults
// for the required description/notes entries, persona, and optional entries.
func TestCharacterLorebookFields(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	saved, err := m.Create(ctx, character.Character{
		Name:        "Mira",
		Persona:     true,
		Description: "A scout.",
		Notes:       "Her old scar aches.",
		Entries: map[string]lorebooks.Spec{
			"scar": {
				Description: "The scar is a map of the northern pass.",
				Keyword:     &lorebooks.Keyword{List: []string{"scar"}},
			},
		},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if !saved.Persona || saved.Notes != "Her old scar aches." {
		t.Fatalf("saved = %+v", saved)
	}
	if saved.DescriptionTrigger == nil || saved.DescriptionTrigger.OnTurnCount == nil ||
		*saved.DescriptionTrigger.OnTurnCount != 1 || saved.DescriptionTrigger.Transient {
		t.Fatalf("description trigger = %+v", saved.DescriptionTrigger)
	}
	if saved.NotesTrigger == nil || !saved.NotesTrigger.Transient || saved.NotesTrigger.Keyword == nil {
		t.Fatalf("notes trigger = %+v", saved.NotesTrigger)
	}
	if got := saved.NotesTrigger.Keyword.List; len(got) != 1 || got[0] != "Mira" || saved.NotesTrigger.Keyword.Fuzzy == nil || !*saved.NotesTrigger.Keyword.Fuzzy {
		t.Fatalf("notes keywords = %+v", saved.NotesTrigger.Keyword)
	}
	if saved.Entries["scar"].Description == "" {
		t.Fatalf("entries = %+v", saved.Entries)
	}

	saved.Notes = "A newer note."
	saved.Persona = false
	saved.DescriptionTrigger.Transient = true
	updated, err := m.Update(ctx, saved)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Notes != "A newer note." || updated.Persona || !updated.DescriptionTrigger.Transient {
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
