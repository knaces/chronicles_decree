package universe_test

import (
	"os"
	"path/filepath"
	"testing"
)

// TestShippedUniversesLoad loads the repository's defaults/universe tree:
// every shipped card must validate, including probability-only lorebook
// entries that have no keyword block. Regression for the LIES card.
func TestShippedUniversesLoad(t *testing.T) {
	t.Parallel()
	root := filepath.Join("..", "..", "..", "defaults", "universe")
	if _, err := os.Stat(root); err != nil {
		t.Skipf("shipped templates not available: %v", err)
	}
	m, _ := newManager(t, root)
	if err := m.Load(); err != nil {
		t.Fatalf("shipped universe load warnings: %v", err)
	}
	const lies = "7L7_Long Interactive Ensemble Simulation"
	list, warnings, err := m.TemplateUniverses()
	if err != nil {
		t.Fatalf("catalog: %v", err)
	}
	if len(warnings) > 0 {
		t.Logf("catalog warnings: %v", warnings)
	}
	found := false
	for _, item := range list {
		if item.Name == lies {
			found = true
		}
	}
	if !found {
		names := make([]string, 0, len(list))
		for _, item := range list {
			names = append(names, item.Name)
		}
		t.Fatalf("LIES universe not in catalog; loaded: %v", names)
	}
	card, action, err := m.InstallTemplate(lies, "skip")
	if err != nil || action != "added" {
		t.Fatalf("install LIES = %+v %q %v", card, action, err)
	}
	if _, err := card.LorebookEntries(); err != nil {
		t.Fatalf("LIES lorebook: %v", err)
	}
}
