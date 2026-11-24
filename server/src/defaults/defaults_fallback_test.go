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
func TestEnsureUserBackfillsGuidedScenario(t *testing.T) {
	t.Parallel()
	got := defaults.EnsureUser(defaults.User{})
	if got.Guided.Scenario.System == "" || got.Guided.Scenario.Schema == "" || got.Guided.Scenario.User == "" {
		t.Fatalf("scenario guided prompts missing: %+v", got.Guided.Scenario)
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
