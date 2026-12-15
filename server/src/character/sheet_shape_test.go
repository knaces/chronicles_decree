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

// TestSheetUpdatedAtTokenRoundTrip pins the exported envelope token: a sheet
// without the key parses with a null token, one with the key preserves it, and
// the key is omitted when unset.
func TestSheetUpdatedAtTokenRoundTrip(t *testing.T) {
	t.Parallel()
	plain, err := character.ParseSheet([]byte(`{"name":"Mira"}`))
	if err != nil {
		t.Fatalf("ParseSheet plain: %v", err)
	}
	if plain.UpdatedAtToken != "" {
		t.Fatalf("missing key loaded as %q, want empty", plain.UpdatedAtToken)
	}
	raw, err := json.Marshal(plain)
	if err != nil {
		t.Fatalf("Marshal plain: %v", err)
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal plain: %v", err)
	}
	if _, ok := doc["updated_at_token"]; ok {
		t.Fatalf("empty token was serialized: %s", raw)
	}

	const token = "2026-12-13T10:00:00.123456789Z"
	stamped, err := character.ParseSheet([]byte(`{"name":"Mira","updated_at_token":"` + token + `"}`))
	if err != nil {
		t.Fatalf("ParseSheet stamped: %v", err)
	}
	if stamped.UpdatedAtToken != token {
		t.Fatalf("token = %q, want %q", stamped.UpdatedAtToken, token)
	}
	raw, err = json.Marshal(stamped)
	if err != nil {
		t.Fatalf("Marshal stamped: %v", err)
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("Unmarshal stamped: %v", err)
	}
	if doc["updated_at_token"] != token {
		t.Fatalf("token round-trip = %v, want %q", doc["updated_at_token"], token)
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
