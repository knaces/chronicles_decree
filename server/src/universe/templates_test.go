package universe_test

import (
	"os"
	"path/filepath"
	"testing"

	"chronicles-decree/server/src/universe"
)

// TestShippedUniversesLoad loads the repository's templates/universe tree:
// every shipped card must validate, including probability-only lorebook
// entries that have no keyword block. Regression for the LIES card.
func TestShippedUniversesLoad(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..", "..", "templates", "universe")
	if _, err := os.Stat(root); err != nil {
		t.Skipf("shipped templates not available: %v", err)
	}
	m := universe.New(root)
	if err := m.Load(); err != nil {
		t.Fatalf("shipped universe load warnings: %v", err)
	}
	const lies = "7L7_Long Interactive Ensemble Simulation"
	card, ok := m.Get(lies)
	if !ok {
		names := make([]string, 0)
		for _, c := range m.List() {
			names = append(names, c.Name)
		}
		t.Fatalf("LIES universe not loaded; loaded: %v", names)
	}
	if _, err := card.LorebookEntries(); err != nil {
		t.Fatalf("LIES lorebook: %v", err)
	}
}
