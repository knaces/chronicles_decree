package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// TestInstructGroupingWrapsCoreGroups pins that the user-level
// instruction grouping wraps card instructions and the scenario block in
// order, and that unwrapped blocks stay between/after them.
func TestInstructGroupingWrapsCoreGroups(t *testing.T) {
	t.Parallel()
	m, _, chatID := newStack(t)
	m.SetDefaults(defaults.User{InstructGrouping: defaults.InstructGrouping{
		SystemHeader:   "<instructions>",
		SystemFooter:   "</instructions>",
		ScenarioHeader: "<scenario>",
		ScenarioFooter: "</scenario>",
	}})

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	var order []string
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceGrouping {
			order = append(order, b.Name+":"+b.Text)
			continue
		}
		if b.Text == "Narrate vividly." {
			order = append(order, "card")
		}
		if b.Text == "Gyms and routes." {
			order = append(order, "scenario")
		}
	}
	want := []string{
		"instructions:<instructions>",
		"card",
		"instructions:</instructions>",
		"scenario:<scenario>",
		"scenario",
		"scenario:</scenario>",
	}
	if strings.Join(order, "|") != strings.Join(want, "|") {
		t.Fatalf("group order = %v, want %v", order, want)
	}
	flat := payload.Flatten()
	if !strings.Contains(flat, "<instructions>\n\nNarrate vividly.\n\n</instructions>") {
		t.Fatalf("flatten missing grouped instructions: %q", flat)
	}
}

// TestInstructGroupingProfileOverride pins that a profile object can
// remove a delimiter while the defaults still supply the rest.
func TestInstructGroupingProfileOverride(t *testing.T) {
	t.Parallel()
	m, store, chatID := newStack(t)
	m.SetDefaults(defaults.User{InstructGrouping: defaults.InstructGrouping{
		SystemHeader:   "<instructions>",
		SystemFooter:   "</instructions>",
		ScenarioHeader: "<scenario>",
		ScenarioFooter: "</scenario>",
	}})
	raw := `{"instruct_grouping":{"instruct_system_header":"","instruct_system_footer":""}}`
	if err := store.UpdateUser(context.Background(), storage.UserRecord{
		ID: 1, Name: "User", Config: raw,
	}, ""); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}

	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	for _, b := range payload.Blocks {
		if b.Source == scroll.SourceGrouping && b.Name == "instructions" {
			t.Fatalf("system delimiters were not removed: %+v", b)
		}
	}
	if !strings.Contains(payload.Flatten(), "<scenario>") {
		t.Fatalf("scenario delimiter lost: %q", payload.Flatten())
	}
}
