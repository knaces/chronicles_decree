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

func TestSettlePutsSmallMistakesRight(t *testing.T) {
	schema := map[string]any{
		"additionalProperties": false,
		"properties": map[string]any{
			"tags": map[string]any{}, "post_instructions": map[string]any{},
			"instructions": map[string]any{"items": map[string]any{
				"additionalProperties": false,
				"properties":           map[string]any{"scope": map[string]any{}},
			}},
		},
	}
	set := func(scope any) map[string]any { return map[string]any{"mood": "a", "scope": scope} }
	artifact := map[string]any{
		"author": "model",
		"tags":   []any{" Dark ", "b", "c", "d", "e", "f", "g"},
		"instructions": []any{
			set([]any{"Narrator", "narrative"}), set("party"), set([]any{"the storyteller"}),
			set(nil), set([]any{}), set([]any{"party", 3.0}), set([]any{""}), "not a set",
		},
		"post_instructions": []any{map[string]any{"scope": true, "default_toggle": false}},
	}
	settle(schema, artifact)
	switchOn(artifact)
	on := map[string]any{"default_toggle": true}
	want := map[string]any{
		"tags": []any{"dark", "b", "c", "d", "e", "f"},
		"instructions": []any{
			map[string]any{"scope": []any{"user", "universe", "narrative"}, "default_toggle": true},
			map[string]any{"scope": []any{"party"}, "default_toggle": true},
			on, on, on, on, on, "not a set",
		},
		"post_instructions": []any{map[string]any{"default_toggle": false}},
	}
	if !reflect.DeepEqual(artifact, want) {
		t.Fatalf("artifact = %v\nwant %v", artifact, want)
	}
}
