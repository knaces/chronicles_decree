package character_test

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/src/character"
)

// TestSheetTransientRoundTrip pins that an explicit false on notes (whose
// default is true) survives storage instead of being treated as unset.
func TestSheetTransientRoundTrip(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	transient := false
	saved, err := m.Create(ctx, character.Character{
		Name:  "Mira",
		Notes: character.Entry{Content: "Her scar aches.", Transient: &transient},
	})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if saved.Notes.Transient == nil || *saved.Notes.Transient {
		t.Fatalf("create notes transient = %+v", saved.Notes.Transient)
	}
	got, err := m.Get(ctx, saved.ID)
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if got.Notes.Transient == nil || *got.Notes.Transient {
		t.Fatalf("stored notes transient = %+v", got.Notes.Transient)
	}

	enabled := true
	got.Description.Transient = &enabled
	updated, err := m.Update(ctx, got)
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Description.Transient == nil || !*updated.Description.Transient {
		t.Fatalf("description transient = %+v", updated.Description.Transient)
	}
	if updated.Notes.Transient == nil || *updated.Notes.Transient {
		t.Fatalf("notes transient changed = %+v", updated.Notes.Transient)
	}
}

// TestSheetJSONShape pins the wire shape: description and notes are one
// object each (content + trigger), and every missing field takes its
// documented default.
func TestSheetJSONShape(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	saved, err := m.Create(ctx, character.Character{Name: "Mira"})
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	raw, err := json.Marshal(saved)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	if _, ok := doc["description_trigger"]; ok {
		t.Fatalf("legacy trigger field leaked: %s", raw)
	}
	desc, ok := doc["description"].(map[string]any)
	if !ok {
		t.Fatalf("description = %T", doc["description"])
	}
	if desc["content"] != "" || desc["enabled"] != true {
		t.Fatalf("description defaults = %+v", desc)
	}
	if desc["on_turn_count"] != float64(1) {
		t.Fatalf("description on_turn_count = %v", desc["on_turn_count"])
	}
	keyword, ok := desc["keyword"].(map[string]any)
	if !ok || keyword["fuzzy"] != false {
		t.Fatalf("description keyword = %+v", desc["keyword"])
	}
	if list, ok := keyword["list"].([]any); !ok || len(list) != 0 {
		t.Fatalf("description keyword list = %+v", keyword["list"])
	}
	scope, ok := desc["scope"].(map[string]any)
	if !ok || scope["chat"] != true || scope["active_party"] != true {
		t.Fatalf("description scope = %+v", desc["scope"])
	}
	if _, ok := desc["transient"]; ok {
		t.Fatalf("description should omit transient: %+v", desc)
	}

	notes, ok := doc["notes"].(map[string]any)
	if !ok || notes["content"] != "" || notes["transient"] != true {
		t.Fatalf("notes defaults = %+v", doc["notes"])
	}
	notesKeyword, ok := notes["keyword"].(map[string]any)
	if !ok {
		t.Fatalf("notes keyword = %T", notes["keyword"])
	}
	names, ok := notesKeyword["list"].([]any)
	if !ok || len(names) != 1 || names[0] != "{{self}}" || notesKeyword["fuzzy"] != true {
		t.Fatalf("notes keyword = %+v", notesKeyword)
	}
	notesScope, ok := notes["scope"].(map[string]any)
	if !ok || notesScope["chat"] != true || notesScope["active_party"] != false {
		t.Fatalf("notes scope = %+v", notes["scope"])
	}
}
