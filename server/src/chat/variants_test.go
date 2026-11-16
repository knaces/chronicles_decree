package chat

import (
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestWithReasoning covers the turn-metadata side of provider "thinking":
// replace, clear, and never mutate the caller's map (drafts share it).
func TestWithReasoning(t *testing.T) {
	t.Parallel()
	source := storage.TurnMeta{Extra: map[string]any{"reasoning": "old", "other": 1}}

	next := withReasoning(source, "new")
	if next.Extra["reasoning"] != "new" || next.Extra["other"] != 1 {
		t.Fatalf("replaced meta = %+v", next.Extra)
	}
	if source.Extra["reasoning"] != "old" {
		t.Fatalf("caller map mutated: %+v", source.Extra)
	}

	cleared := withReasoning(next, "")
	if _, ok := cleared.Extra["reasoning"]; ok {
		t.Fatalf("stale reasoning kept: %+v", cleared.Extra)
	}
	if cleared.Extra["other"] != 1 {
		t.Fatalf("unrelated extra lost: %+v", cleared.Extra)
	}

	if empty := withReasoning(storage.TurnMeta{}, ""); empty.Extra != nil {
		t.Fatalf("empty meta grew an extra map: %+v", empty.Extra)
	}
}
