package defaults_test

import (
	"testing"

	"chronicles-decree/server/src/defaults"
)

// TestMergeScrollBudgetInheritsMergedBase pins S-05: a sparse new-style budget
// (explicit mode, omitted fields) inherits the merged base -- deployment
// overrides included -- instead of the built-in fallbacks.
func TestMergeScrollBudgetInheritsMergedBase(t *testing.T) {
	t.Parallel()
	base := defaults.EnsureUser(defaults.User{}).Scroll
	// Stand-ins for deployment-level user.scroll.budget overrides.
	base.Budget.RecentRounds = 6
	base.Budget.Compression = "high"
	base.Budget.CurrentTurnPercent = 7
	base.Budget.RampMin = 9000
	base.Budget.RebuildTurns = 12

	merged := defaults.MergeScroll(base, map[string]any{
		"budget": map[string]any{"mode": "advanced"},
	})
	if merged.Budget.Mode != "advanced" {
		t.Fatalf("mode = %q", merged.Budget.Mode)
	}
	if merged.Budget.RecentRounds != 6 {
		t.Fatalf("recent rounds = %d, want the base's 6", merged.Budget.RecentRounds)
	}
	if merged.Budget.Compression != "high" {
		t.Fatalf("compression = %q, want the base's high", merged.Budget.Compression)
	}
	if merged.Budget.CurrentTurnPercent != 7 {
		t.Fatalf("current turn percent = %d, want 7", merged.Budget.CurrentTurnPercent)
	}
	if merged.Budget.RampMin != 9000 {
		t.Fatalf("ramp min = %d, want 9000", merged.Budget.RampMin)
	}
	if merged.Budget.RebuildTurns != 12 {
		t.Fatalf("rebuild turns = %d, want 12", merged.Budget.RebuildTurns)
	}
	// Omitted lore fields must inherit, never collapse to a literal zero: a
	// zero append budget would defer every reference on every pull.
	if merged.Budget.LorePercent != base.Budget.LorePercent {
		t.Fatalf("lore percent = %d, want base %d", merged.Budget.LorePercent, base.Budget.LorePercent)
	}
	if merged.Budget.LoreAppendPercent == 0 {
		t.Fatal("omitted append budget collapsed to zero")
	}
}

// TestMergeScrollBudgetPresentZeroWins pins the other half: a field that is
// present in the stored block is literal, so 0 still means "uncapped/disabled"
// and an explicit rebuild_turns 0 still means "auto".
func TestMergeScrollBudgetPresentZeroWins(t *testing.T) {
	t.Parallel()
	base := defaults.EnsureUser(defaults.User{}).Scroll
	base.Budget.LorePercent = 30
	base.Budget.LoreTokens = 5000
	base.Budget.RebuildTurns = 12

	merged := defaults.MergeScroll(base, map[string]any{
		"budget": map[string]any{
			"mode": "advanced", "lore_percent": 0, "lore_tokens": 0,
			"lore_append_percent": 0, "rebuild_turns": 0,
		},
	})
	if merged.Budget.LorePercent != 0 || merged.Budget.LoreTokens != 0 {
		t.Fatalf("lore caps = %d/%d, want explicit 0/0", merged.Budget.LoreTokens, merged.Budget.LorePercent)
	}
	if merged.Budget.LoreAppendPercent != 0 {
		t.Fatalf("append percent = %d, want explicit 0", merged.Budget.LoreAppendPercent)
	}
	if merged.Budget.RebuildTurns != 0 {
		t.Fatalf("rebuild turns = %d, want explicit 0 (auto)", merged.Budget.RebuildTurns)
	}
}
