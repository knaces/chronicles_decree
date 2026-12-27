package scroll

import (
	"math"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func testBudgetConfig() ScrollBudgetConfig {
	return ScrollBudgetConfig{}
}

func round(v float64) int { return int(math.Round(v)) }

func TestPlanBudgetSimpleRampEnds(t *testing.T) {
	cfg := testBudgetConfig()
	hard := BudgetHard{Instructions: 1000, CurrentTurn: 500, RecentRounds: 1000, Lore: 1000}
	small, err := PlanBudget(BudgetInput{MCW: 8192, Config: cfg, Hard: hard})
	if err != nil {
		t.Fatalf("PlanBudget small: %v", err)
	}
	if small.Available != 8192-3500 {
		t.Fatalf("AT = %d, want %d", small.Available, 8192-3500)
	}
	if small.Targets.Reserved != round(float64(small.Available)*0.15) ||
		small.Targets.Verbatim != round(float64(small.Available)*0.55) ||
		small.Targets.Compression != round(float64(small.Available)*0.20) {
		t.Fatalf("8k targets = %+v (AT %d)", small.Targets, small.Available)
	}
	if sum := small.Targets.Reserved + small.Targets.Verbatim + small.Targets.Compression + small.Targets.Summary; sum != small.Available {
		t.Fatalf("targets sum = %d, want AT %d", sum, small.Available)
	}
	if small.Scale != 0 {
		t.Fatalf("scale at ramp_min = %v, want 0", small.Scale)
	}

	large, err := PlanBudget(BudgetInput{MCW: 65536, Config: cfg, Hard: hard})
	if err != nil {
		t.Fatalf("PlanBudget large: %v", err)
	}
	if large.Targets.Reserved != round(float64(large.Available)*0.20) ||
		large.Targets.Verbatim != round(float64(large.Available)*0.45) ||
		large.Targets.Compression != round(float64(large.Available)*0.25) {
		t.Fatalf("64k targets = %+v (AT %d)", large.Targets, large.Available)
	}
	if large.Scale != 1 {
		t.Fatalf("scale = %v, want 1", large.Scale)
	}
	if sum := large.Targets.Reserved + large.Targets.Verbatim + large.Targets.Compression + large.Targets.Summary; sum != large.Available {
		t.Fatalf("64k targets sum = %d, want AT %d", sum, large.Available)
	}
}

func TestPlanBudgetSimpleDefaultAndCompressionOff(t *testing.T) {
	cfg := ScrollBudgetConfig{}
	hard := BudgetHard{Instructions: 4000, CurrentTurn: 2000, RecentRounds: 4000, Lore: 2000}
	report, err := PlanBudget(BudgetInput{MCW: 32768, Config: cfg, Hard: hard})
	if err != nil {
		t.Fatalf("PlanBudget: %v", err)
	}
	if report.Mode != "simple" || report.Preset != "balanced" || report.Compression != "balanced" {
		t.Fatalf("normalized mode/preset/compression = %+v", report)
	}
	s := (32768.0 - 8192.0) / (65536.0 - 8192.0)
	if report.Targets.Reserved != round(float64(report.Available)*(0.15+0.05*s)) ||
		report.Targets.Verbatim != round(float64(report.Available)*(0.55-0.10*s)) ||
		report.Targets.Compression != round(float64(report.Available)*(0.20+0.05*s)) {
		t.Fatalf("simple auto targets = %+v", report.Targets)
	}

	off := cfg
	off.Compression = "off"
	offReport, err := PlanBudget(BudgetInput{MCW: 32768, Config: off, Hard: hard})
	if err != nil {
		t.Fatalf("PlanBudget off: %v", err)
	}
	if offReport.Targets.Compression != 0 {
		t.Fatalf("compression off target = %d", offReport.Targets.Compression)
	}
	if offReport.Targets.Summary != report.Targets.Summary || offReport.Targets.Verbatim <= report.Targets.Verbatim {
		t.Fatalf("the room of compressed turns did not go to verbatim ones: %+v vs %+v", offReport.Targets, report.Targets)
	}
	if sum := offReport.Targets.Reserved + offReport.Targets.Verbatim + offReport.Targets.Compression + offReport.Targets.Summary; sum != offReport.Available {
		t.Fatalf("off targets sum = %d, want %d", sum, offReport.Available)
	}
	// Legacy aliases are dropped (unknown -> balanced, not strong/light).
	if got := NormalizeCompressionProfile("high"); got != "balanced" {
		t.Fatalf("legacy alias high -> %q, want balanced", got)
	}
	if got := CompressionKeep("strong", 0); got != 0.5 {
		t.Fatalf("strong keep = %v", got)
	}
	if got := CompressionKeep("custom", 0.3); got != 0.3 {
		t.Fatalf("custom keep = %v", got)
	}
	if got := CompressionKeep("custom", 0); got != 0.65 {
		t.Fatalf("custom default keep = %v", got)
	}
	if got := CompressionKeep("off", 0); got != 0 {
		t.Fatalf("off keep = %v", got)
	}
}

func TestPlanBudgetTraditional(t *testing.T) {
	cfg := ScrollBudgetConfig{Preset: "traditional"}
	report, err := PlanBudget(BudgetInput{
		MCW: 32768, Config: cfg,
		Hard: BudgetHard{Instructions: 4000, CurrentTurn: 2000, RecentRounds: 4000, Lore: 2000},
	})
	if err != nil {
		t.Fatalf("PlanBudget: %v", err)
	}
	if report.Targets.Compression != 0 || report.Targets.Summary != 0 || report.SummaryOn {
		t.Fatalf("traditional targets = %+v summaryOn=%v", report.Targets, report.SummaryOn)
	}
	if report.Targets.Reserved+report.Targets.Verbatim != report.Available {
		t.Fatalf("traditional split = %+v AT %d", report.Targets, report.Available)
	}
}

func TestPlanBudgetAdvancedExplicitAndFallback(t *testing.T) {
	zero := 0.0
	v := 0.6
	r := 0.4
	cfg := ScrollBudgetConfig{Mode: "advanced", Compression: "off"}
	cfg.Shares = BudgetShares{Reserved: &r, Verbatim: &v, Compression: &zero}
	report, err := PlanBudget(BudgetInput{
		MCW: 32768, Config: cfg,
		Hard: BudgetHard{Instructions: 4000, CurrentTurn: 1000, RecentRounds: 3000, Lore: 2000},
	})
	if err != nil {
		t.Fatalf("PlanBudget advanced: %v", err)
	}
	if report.Targets.Compression != 0 || report.Targets.Summary != 0 {
		t.Fatalf("explicit zero buckets = %+v", report.Targets)
	}
	if report.Targets.Reserved != round(float64(report.Available)*0.4) ||
		report.Targets.Verbatim != round(float64(report.Available)*0.6) {
		t.Fatalf("explicit shares = %+v", report.Targets)
	}

	// Percent-shaped Advanced shares resolve identically.
	pR, pV, pC := 40.0, 60.0, 0.0
	pctCfg := ScrollBudgetConfig{Mode: "advanced", Compression: "off",
		Shares: BudgetShares{Reserved: &pR, Verbatim: &pV, Compression: &pC}}
	pctReport, err := PlanBudget(BudgetInput{MCW: 32768, Config: pctCfg, Hard: BudgetHard{
		Instructions: 4000, CurrentTurn: 1000, RecentRounds: 3000, Lore: 2000}})
	if err != nil {
		t.Fatalf("PlanBudget percent shares: %v", err)
	}
	if pctReport.Targets != report.Targets {
		t.Fatalf("percent targets = %+v, want %+v", pctReport.Targets, report.Targets)
	}

	// Incomplete shares fall back to the configured Simple preset and warn.
	incomplete := ScrollBudgetConfig{Mode: "advanced", Preset: "traditional"}
	incomplete.Shares = BudgetShares{Verbatim: &v}
	fallback, err := PlanBudget(BudgetInput{
		MCW: 32768, Config: incomplete,
		Hard: BudgetHard{Instructions: 4000, CurrentTurn: 1000, RecentRounds: 3000, Lore: 2000},
	})
	if err != nil {
		t.Fatalf("PlanBudget fallback: %v", err)
	}
	if fallback.Targets.Compression != 0 || fallback.Targets.Summary != 0 {
		t.Fatalf("traditional fallback buckets = %+v", fallback.Targets)
	}
	if fallback.Targets.Reserved+fallback.Targets.Verbatim != fallback.Available {
		t.Fatalf("fallback split = %+v", fallback.Targets)
	}
	found := false
	for _, w := range fallback.Warnings {
		if strings.Contains(w, "advanced shares incomplete") {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing advanced fallback warning: %v", fallback.Warnings)
	}

	// Over-100 fractional shares are incomplete/invalid, not tiny percentages.
	over := 0.6
	overCfg := ScrollBudgetConfig{Mode: "advanced", Shares: BudgetShares{
		Reserved: &over, Verbatim: &over, Compression: &over}}
	overReport, err := PlanBudget(BudgetInput{MCW: 32768, Config: overCfg, Hard: BudgetHard{
		Instructions: 4000, CurrentTurn: 1000, RecentRounds: 3000, Lore: 2000}})
	if err != nil {
		t.Fatalf("PlanBudget over: %v", err)
	}
	if len(overReport.Warnings) == 0 || !strings.Contains(strings.Join(overReport.Warnings, " "), "advanced shares incomplete") {
		t.Fatalf("over-100 did not fall back: %+v", overReport)
	}
}

func TestPlanBudgetHardErrorAndDeficit(t *testing.T) {
	_, err := PlanBudget(BudgetInput{
		MCW: 8192, Config: testBudgetConfig(),
		Hard: BudgetHard{Instructions: 8000, CurrentTurn: 1000},
	})
	if err == nil {
		t.Fatal("missing hard error for INSTRUCT + CT overflow")
	}
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("hard error code = %v", err)
	}
	if !strings.Contains(err.Error(), "instructions") || !strings.Contains(err.Error(), "current turn") {
		t.Fatalf("hard error does not name components: %v", err)
	}

	deficit, err := PlanBudget(BudgetInput{
		MCW: 8192, Config: testBudgetConfig(),
		Hard: BudgetHard{Instructions: 5000, CurrentTurn: 2000, RecentRounds: 3000, Lore: 2000},
	})
	if err != nil {
		t.Fatalf("deficit should warn not error: %v", err)
	}
	if deficit.Available != 0 {
		t.Fatalf("deficit AT = %d, want 0", deficit.Available)
	}
	if !strings.Contains(strings.Join(deficit.Warnings, " "), "hard requirements") {
		t.Fatalf("deficit warnings = %v", deficit.Warnings)
	}
}

func TestDraftShares(t *testing.T) {
	if _, err := DraftShares(ShareDraftRequest{MCW: 0}); err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("MCW<=0 error = %v", err)
	}
	resp, err := DraftShares(ShareDraftRequest{MCW: 16384})
	if err != nil {
		t.Fatalf("DraftShares: %v", err)
	}
	if resp.Mode != "simple" || resp.Preset != "balanced" {
		t.Fatalf("draft normalization = %+v", resp)
	}
	sum := resp.Targets.Reserved + resp.Targets.Verbatim + resp.Targets.Compression + resp.Targets.Summary
	if sum != 16384 {
		t.Fatalf("draft targets sum = %d, want 16384", sum)
	}
	r, v, c, cot := 40.0, 30.0, 20.0, true
	adv, err := DraftShares(ShareDraftRequest{
		MCW: 10000, Mode: "advanced", Preset: "traditional", COT: &cot,
		Shares: BudgetShares{Reserved: &r, Verbatim: &v, Compression: &c},
	})
	if err != nil {
		t.Fatalf("DraftShares advanced: %v", err)
	}
	if adv.Targets.Reserved != 4000 || adv.Targets.Verbatim != 3000 ||
		adv.Targets.Compression != 2000 || adv.Targets.Summary != 1000 {
		t.Fatalf("advanced draft targets = %+v", adv.Targets)
	}
	off, err := DraftShares(ShareDraftRequest{MCW: 10000, CompressionProfile: "off"})
	if err != nil {
		t.Fatalf("DraftShares off: %v", err)
	}
	if off.Targets.Compression != 0 {
		t.Fatalf("off draft compression = %d", off.Targets.Compression)
	}
}

func TestAutoRebuildTurnsTable(t *testing.T) {
	cases := map[int]int{8192: 4, 16384: 4, 32768: 8, 48000: 12, 65536: 16, 131072: 32}
	for mcw, want := range cases {
		if got := AutoRebuildTurns(mcw); got != want {
			t.Fatalf("AutoRebuildTurns(%d) = %d, want %d", mcw, got, want)
		}
	}
}

func TestResolveMCWAndRebuildTurns(t *testing.T) {
	zero := 0
	neg := -10
	positive := 12345
	if _, err := ResolveMCW(ChatSettings{MaxTokens: &zero}, ConnectionSnapshot{ContextSize: 8192}); err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("chat zero MCW error = %v", err)
	}
	if _, err := ResolveMCW(ChatSettings{MaxTokens: &neg}, ConnectionSnapshot{ContextSize: 8192}); err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("chat negative MCW error = %v", err)
	}
	if _, err := ResolveMCW(ChatSettings{}, ConnectionSnapshot{ContextSize: 0}); err == nil || !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("connection zero MCW error = %v", err)
	}
	got, err := ResolveMCW(ChatSettings{MaxTokens: &positive}, ConnectionSnapshot{ContextSize: 8192})
	if err != nil || got != 12345 {
		t.Fatalf("chat override MCW = %d err=%v", got, err)
	}
	got, err = ResolveMCW(ChatSettings{}, ConnectionSnapshot{ContextSize: 8192})
	if err != nil || got != 8192 {
		t.Fatalf("connection MCW = %d err=%v", got, err)
	}
	// The model's limit holds the context size down, and only then.
	limited := ConnectionSnapshot{ContextSize: 200000, InputLimit: 195904}
	if got, err := ResolveMCW(ChatSettings{}, limited); err != nil || got != 195904 {
		t.Fatalf("MCW at the model limit = %d err=%v", got, err)
	}
	if got, err := ResolveMCW(ChatSettings{MaxTokens: &positive}, limited); err != nil || got != positive {
		t.Fatalf("MCW under the model limit = %d err=%v", got, err)
	}
	// A chat may go above its connection, not above the model.
	small, above, over := ConnectionSnapshot{ContextSize: 8192, InputLimit: 195904}, 100000, 500000
	if got, err := ResolveMCW(ChatSettings{MaxTokens: &above}, small); err != nil || got != above {
		t.Fatalf("chat above its connection = %d err=%v", got, err)
	}
	if got, err := ResolveMCW(ChatSettings{MaxTokens: &over}, small); err != nil || got != 195904 {
		t.Fatalf("chat above the model = %d err=%v", got, err)
	}

	if r := ResolveRebuildTurns(ChatSettings{}, ScrollBudgetConfig{RebuildTurns: 9}, 32768); r != 9 {
		t.Fatalf("connection RBT = %d, want 9", r)
	}
	if r := ResolveRebuildTurns(ChatSettings{}, ScrollBudgetConfig{RebuildTurns: 0}, 32768); r != AutoRebuildTurns(32768) {
		t.Fatalf("auto RBT = %d", r)
	}
	auto := 0
	if r := ResolveRebuildTurns(ChatSettings{RebuildTurns: &auto}, ScrollBudgetConfig{RebuildTurns: 9}, 32768); r != AutoRebuildTurns(32768) {
		t.Fatalf("chat explicit 0 RBT = %d, want auto", r)
	}
	three := 3
	if r := ResolveRebuildTurns(ChatSettings{RebuildTurns: &three}, ScrollBudgetConfig{RebuildTurns: 9}, 32768); r != 3 {
		t.Fatalf("chat explicit RBT = %d, want 3", r)
	}
}
