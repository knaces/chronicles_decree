package scroll

import "testing"

// TestPreviewBudgetFillsConfiguredCT pins the configured current-turn buffer
// used by the Settings preview.
func TestPreviewBudgetFillsConfiguredCT(t *testing.T) {
	t.Parallel()
	cfg := testBudget()
	cfg.CurrentTurnTokens = 700

	report := PreviewBudget(10000, cfg, BudgetHard{Instruct: 100, Recent: 200}, 0, 0)
	if report.Hard.CurrentTurn != 700 {
		t.Fatalf("CT = %d, want 700", report.Hard.CurrentTurn)
	}
	if report.AT != 10000-100-700-200 {
		t.Fatalf("AT = %d, want 9000", report.AT)
	}
	if report.MCW != 10000 {
		t.Fatalf("MCW = %d", report.MCW)
	}
}

// TestPreviewBudgetPercentCT pins the percent fallback and its clamp.
func TestPreviewBudgetPercentCT(t *testing.T) {
	t.Parallel()
	cfg := testBudget()
	cfg.CurrentTurnPercent = 5

	report := PreviewBudget(10000, cfg, BudgetHard{}, 0, 0)
	if report.Hard.CurrentTurn != 512 {
		t.Fatalf("CT = %d, want 512 (500 clamped up)", report.Hard.CurrentTurn)
	}
}

// TestPreviewBudgetLoreCeiling pins the shared lore ceiling rule.
func TestPreviewBudgetLoreCeiling(t *testing.T) {
	t.Parallel()
	cfg := testBudget()
	cfg.LorePercent = 25

	report := PreviewBudget(40000, cfg, BudgetHard{}, 0, 0)
	if report.LoreBudget != 10000 {
		t.Fatalf("lore ceiling = %d, want 10000", report.LoreBudget)
	}

	cfg.LoreTokens = 4000
	report = PreviewBudget(40000, cfg, BudgetHard{}, 0, 0)
	if report.LoreBudget != 4000 {
		t.Fatalf("lore ceiling = %d, want 4000", report.LoreBudget)
	}
}

// TestPreviewBudgetShares pins the shared formula and the hard-block split.
func TestPreviewBudgetShares(t *testing.T) {
	t.Parallel()
	cfg := testBudget()
	report := PreviewBudget(8192, cfg, BudgetHard{
		Instruct: 1000, CurrentTurn: 500, Recent: 1000, Lore: 500,
	}, 0, 0)
	if report.AT != 8192-3000 {
		t.Fatalf("AT = %d", report.AT)
	}
	if report.Targets.Reserved != round(float64(report.AT)*0.15) ||
		report.Targets.Verbatim != round(float64(report.AT)*0.55) ||
		report.Targets.Compression != round(float64(report.AT)*0.20) {
		t.Fatalf("targets = %+v", report.Targets)
	}
	if sum := report.Targets.Reserved + report.Targets.Verbatim +
		report.Targets.Compression + report.Targets.Summary; sum != report.AT {
		t.Fatalf("target sum = %d, want AT %d", sum, report.AT)
	}
}
