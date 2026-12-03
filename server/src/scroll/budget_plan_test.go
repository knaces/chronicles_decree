package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/defaults"
)

func testBudget() defaults.Budget {
	return defaults.EnsureBudget(defaults.Budget{})
}

// TestPlanBudgetShares pins the default formula at the ramp ends.
func TestPlanBudgetShares(t *testing.T) {
	t.Parallel()
	cfg := testBudget()
	hard := BudgetHard{Instruct: 1000, CurrentTurn: 500, Recent: 1000, Lore: 1000}

	small := PlanBudget(8192, cfg, hard, 0, 0)
	if small.AT != 8192-3500 {
		t.Fatalf("small AT = %d", small.AT)
	}
	// 8k: R 15%, V 55%, C 20%, S 10%.
	if small.Targets.Reserved != round(float64(small.AT)*0.15) ||
		small.Targets.Verbatim != round(float64(small.AT)*0.55) ||
		small.Targets.Compression != round(float64(small.AT)*0.20) {
		t.Fatalf("8k targets = %+v (AT %d)", small.Targets, small.AT)
	}
	if sum := small.Targets.Reserved + small.Targets.Verbatim + small.Targets.Compression + small.Targets.Summary; sum != small.AT {
		t.Fatalf("targets sum = %d, want AT %d", sum, small.AT)
	}

	large := PlanBudget(65536, cfg, hard, 0, 0)
	// 64k+: R 20%, V 45%, C 25%, S 10%.
	if large.Targets.Reserved != round(float64(large.AT)*0.20) ||
		large.Targets.Verbatim != round(float64(large.AT)*0.45) ||
		large.Targets.Compression != round(float64(large.AT)*0.25) {
		t.Fatalf("64k targets = %+v (AT %d)", large.Targets, large.AT)
	}
	if large.Scale != 1 {
		t.Fatalf("scale = %v, want 1", large.Scale)
	}
}

// TestPlanBudgetTraditional pins the verbatim-only preset.
func TestPlanBudgetTraditional(t *testing.T) {
	t.Parallel()
	cfg := testBudget()
	cfg.Preset = "traditional"
	report := PlanBudget(32768, cfg, BudgetHard{Instruct: 4000, CurrentTurn: 2000, Recent: 4000, Lore: 2000}, 0, 0)
	if report.Targets.Compression != 0 || report.Targets.Summary != 0 {
		t.Fatalf("traditional targets = %+v", report.Targets)
	}
	if report.Targets.Reserved+report.Targets.Verbatim != report.AT {
		t.Fatalf("traditional split = %+v AT %d", report.Targets, report.AT)
	}
}

// TestPlanBudgetAdvancedDisables pins explicit shares and summary off.
func TestPlanBudgetAdvancedDisables(t *testing.T) {
	t.Parallel()
	zero := 0.0
	v := 0.6
	r := 0.2
	cfg := testBudget()
	cfg.Mode = "advanced"
	cfg.Compression = "off"
	cfg.Shares.Summary = &zero
	cfg.Shares.Verbatim = &v
	cfg.Shares.Reserved = &r
	report := PlanBudget(32768, cfg, BudgetHard{Instruct: 4000, CurrentTurn: 1000, Recent: 3000, Lore: 2000}, 2000, 0)
	if report.Targets.Compression != 0 || report.Targets.Summary != 0 {
		t.Fatalf("disabled buckets = %+v", report.Targets)
	}
	if report.Targets.Reserved != round(float64(report.AT)*0.2) || report.Targets.Verbatim != round(float64(report.AT)*0.6) {
		t.Fatalf("explicit shares = %+v", report.Targets)
	}
}

// TestPlanBudgetDeficit pins LB starvation and the hard warning.
func TestPlanBudgetDeficit(t *testing.T) {
	t.Parallel()
	report := PlanBudget(8192, testBudget(), BudgetHard{
		Instruct: 5000, CurrentTurn: 2000, Recent: 3000, Lore: 2000,
	}, 2000, 0)
	if report.AT != 0 {
		t.Fatalf("AT = %d, want 0", report.AT)
	}
	if len(report.Warnings) == 0 || !strings.Contains(strings.Join(report.Warnings, " "), "hard requirements") {
		t.Fatalf("warnings = %v", report.Warnings)
	}
}

// TestPlanBudgetHardError pins the protected minimum: INSTRUCT + CT over
// MCW is a hard error, not a deficit warning.
func TestPlanBudgetHardError(t *testing.T) {
	t.Parallel()
	report := PlanBudget(8192, testBudget(), BudgetHard{
		Instruct: 8000, CurrentTurn: 1000,
	}, 0, 0)
	if report.HardError == "" {
		t.Fatal("missing hard error for INSTRUCT + CT overflow")
	}
	if len(report.Warnings) != 0 {
		t.Fatalf("hard error should not also warn: %v", report.Warnings)
	}
}

func TestAutoRebuildTurns(t *testing.T) {
	t.Parallel()
	cases := map[int]int{8192: 4, 16384: 4, 32768: 8, 48000: 12, 65536: 16, 131072: 32}
	for mcw, want := range cases {
		if got := AutoRebuildTurns(mcw); got != want {
			t.Fatalf("AutoRebuildTurns(%d) = %d, want %d", mcw, got, want)
		}
	}
}

func TestCompressionKeep(t *testing.T) {
	t.Parallel()
	if CompressionKeep("strong") != 0.5 || CompressionKeep("balanced") != 0.65 ||
		CompressionKeep("light") != 0.8 || CompressionKeep("off") != 0 {
		t.Fatal("compression keep mapping drifted")
	}
}

func round(v float64) int { return int(v + 0.5) }
