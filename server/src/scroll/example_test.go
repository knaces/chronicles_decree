package scroll_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/scroll"
)

// TestUniverseExampleStaticBlock pins the optional universe example text as
// a static block after the card instructions.
func TestUniverseExampleStaticBlock(t *testing.T) {
	t.Parallel()
	card := strings.Replace(cardJSON, `"note": "meta",`, `"note": "meta",
  "example": "Example scene text.",`, 1)
	m, _, chatID := newStackCard(t, card)
	payload, err := m.ContextWindow(context.Background(), chatID)
	if err != nil {
		t.Fatalf("ContextWindow: %v", err)
	}
	for _, block := range payload.Blocks {
		if block.Source == scroll.SourceCardExample {
			if !strings.Contains(block.Text, "Example scene text.") {
				t.Fatalf("example text = %q", block.Text)
			}
			return
		}
	}
	t.Fatalf("example block missing: %+v", payload.Blocks)
}
