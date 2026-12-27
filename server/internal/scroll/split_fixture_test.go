package scroll

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

const splitFixture = "testdata/budget_split.json"

type splitCase struct {
	Budget       ScrollBudgetConfig `json:"budget"`
	ContextSize  int                `json:"context_size"`
	Targets      BudgetTargets      `json:"targets"`
	RebuildTurns int                `json:"rebuild_turns"`
}

// The browser shows the split beside its settings with a formula of its own
// (ui/nuxtui/src/stores/scroll-budget-core.ts). Its tests read this file too,
// so the two cannot drift apart. UPDATE_FIXTURES=1 writes it anew.
func TestSplitFixtureMatchesTheBrowser(t *testing.T) {
	share := func(v float64) *float64 { return &v }
	yes, no := true, false
	var cases []splitCase
	for _, budget := range []ScrollBudgetConfig{
		{Mode: "simple", Preset: "balanced"},
		{Mode: "simple", Preset: "traditional"},
		{Mode: "advanced", Preset: "balanced", Compression: "off"},
		{Mode: "advanced", Preset: "traditional"},
		{Mode: "advanced", Shares: BudgetShares{Reserved: share(10), Verbatim: share(60), Compression: share(20)}},
		{Mode: "advanced", Shares: BudgetShares{Reserved: share(0.3), Verbatim: share(0.4), Compression: share(0.2)}},
		{Mode: "advanced", Shares: BudgetShares{Reserved: share(50), Verbatim: share(60), Compression: share(20)}},
		{Mode: "advanced", Shares: BudgetShares{Verbatim: share(60)}},
		{Mode: "simple", Preset: "balanced", COT: &no},
		{Mode: "advanced", Preset: "balanced", COT: &no},
		{Mode: "advanced", Preset: "traditional", COT: &yes},
		{Mode: "advanced", COT: &no, Shares: BudgetShares{Reserved: share(10), Verbatim: share(40), Compression: share(20)}},
		{Mode: "advanced", COT: &yes, Shares: BudgetShares{Reserved: share(20), Verbatim: share(50), Compression: share(30)}},
	} {
		for _, size := range []int{2000, 8192, 20000, 32768, 65536, 200000} {
			got, err := DraftShares(ShareDraftRequest{
				MCW: size, Mode: budget.Mode, Preset: budget.Preset, CompressionProfile: budget.Compression, COT: budget.COT, Shares: budget.Shares,
			})
			if err != nil {
				t.Fatal(err)
			}
			cases = append(cases, splitCase{Budget: budget, ContextSize: size, Targets: got.Targets, RebuildTurns: AutoRebuildTurns(size)})
		}
	}
	want, err := json.MarshalIndent(cases, "", " ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("UPDATE_FIXTURES") != "" {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(splitFixture, want, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	saved, err := os.ReadFile(splitFixture)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(bytes.ReplaceAll(saved, []byte("\r\n"), []byte("\n")), want) {
		t.Fatal("the split changed: run this test with UPDATE_FIXTURES=1 and update scroll-budget-core.ts")
	}
}
