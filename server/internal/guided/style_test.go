package guided

import (
	"reflect"
	"testing"

	"chronicles-decree/server/internal/defaults"
)

func TestTagStyleLeavesOnlyTheChosenOne(t *testing.T) {
	styles := map[string]defaults.GuidedStyle{"story": {Tag: "Narrative"}, "party": {Tag: "Free-form party"}}
	artifact := map[string]any{"tags": []any{"sea", "narrative", "free-form party"}}
	tagStyle(artifact, styles, "party")
	if want := []any{"sea", "Free-form party"}; !reflect.DeepEqual(artifact["tags"], want) {
		t.Fatalf("tags = %v, want %v", artifact["tags"], want)
	}
}

func TestSettleScopesFallsBackToEveryone(t *testing.T) {
	set := func(scope any) map[string]any { return map[string]any{"name": "a", "scope": scope} }
	artifact := map[string]any{
		"instructions": []any{
			set([]any{"Narrator", "narrative"}), set("party"), set([]any{"the storyteller"}),
			set(nil), set([]any{}), set([]any{"party", 3.0}), set([]any{""}), "not a set",
		},
		"post_instructions": []any{set(true)},
	}
	settleScopes(artifact)
	var got []any
	for _, item := range artifact["instructions"].([]any)[:7] {
		got = append(got, item.(map[string]any)["scope"])
	}
	want := []any{[]any{"narrator", "narrative"}, []any{"party"}, nil, nil, nil, nil, nil}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("scopes = %v, want %v", got, want)
	}
	if _, kept := artifact["post_instructions"].([]any)[0].(map[string]any)["scope"]; kept {
		t.Fatal("a scope that is no list was kept")
	}
}
