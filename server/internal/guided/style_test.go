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
