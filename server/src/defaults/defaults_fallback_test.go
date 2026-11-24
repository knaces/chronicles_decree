package defaults_test

import (
	"reflect"
	"testing"

	"chronicles-decree/server/src/defaults"
)

// TestEnsureUserMatchesParse pins that the exported fallback path used by
// managers built without Load is identical to parsing an empty file.
func TestEnsureUserMatchesParse(t *testing.T) {
	parsed, err := defaults.Parse([]byte("{}"))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if got := defaults.EnsureUser(defaults.User{}); !reflect.DeepEqual(got, parsed.User) {
		t.Fatalf("EnsureUser = %+v, want %+v", got, parsed.User)
	}
}

// TestEnsureUserPreservesValues pins that fallbacks only fill empty fields.
func TestEnsureUserBackfillsGuidedTemplates(t *testing.T) {
	t.Parallel()
	got := defaults.EnsureUser(defaults.User{})
	if got.Guided.Scenario.Template == "" || got.Guided.Scenario.Schema == "" {
		t.Fatalf("scenario guided prompts missing: %+v", got.Guided.Scenario)
	}
	if got.Guided.Universe.Template == "" || got.Guided.Universe.Schema == "" {
		t.Fatalf("universe guided prompts missing: %+v", got.Guided.Universe)
	}
	if got.Guided.Greeting.Template == "" || got.Guided.Greeting.Schema == "" {
		t.Fatalf("greeting guided prompts missing: %+v", got.Guided.Greeting)
	}
	if got.Guided.Character.System == "" || got.Guided.Character.Schema == "" || got.Guided.Character.User == "" {
		t.Fatalf("character guided prompts missing: %+v", got.Guided.Character)
	}
}

func TestEnsureUserPreservesValues(t *testing.T) {
	in := defaults.User{PartyGeneration: defaults.PartyGeneration{Single: "custom pre"}}
	got := defaults.EnsureUser(in)
	if got.PartyGeneration.Single != "custom pre" {
		t.Fatalf("custom value overwritten: %q", got.PartyGeneration.Single)
	}
	if got.PartyGeneration.Group == "" || got.UniverseGeneration.Party.FinalInstruct == "" {
		t.Fatalf("fallbacks missing: %+v", got)
	}
	if got.PartyGeneration.SingleSticky == "" || got.PartyGeneration.GroupSticky == "" ||
		got.PartyGeneration.PostInstructPiggyback == "" {
		t.Fatalf("party instruction fallbacks missing: %+v", got.PartyGeneration)
	}
}
