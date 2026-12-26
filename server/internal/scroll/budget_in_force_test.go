package scroll

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

// A Simple split sends the prompt its preset makes, whatever Advanced values
// are still saved beside it.
func TestSimpleSplitIgnoresSavedAdvancedValues(t *testing.T) {
	rounds := 1
	r, v, c := 60.0, 10.0, 5.0
	leftover := ScrollBudgetConfig{
		Compression: "off", RebuildTurns: 1,
		RecentRounds: &rounds, Shares: BudgetShares{Reserved: &r, Verbatim: &v, Compression: &c},
	}
	snap := Snapshot{}
	for i := 0; i < 40; i++ {
		id := string(rune('A' + i))
		snap.Rows = append(snap.Rows,
			Row{ID: "u" + id, Position: 2*i + 1, Role: "user", Text: strings.Repeat("u", 80)},
			Row{ID: "a" + id, Position: 2*i + 2, Role: "assistant", Text: strings.Repeat("a", 120), CompressedText: "short"})
	}
	pull := func(cfg ScrollBudgetConfig) Payload {
		t.Helper()
		conn := testConn(4000)
		conn.Scroll.Budget = cfg
		payload, err := newEngineForTest(newTestClock(), func() float64 { return 0.5 }).Pull(context.Background(),
			&memSource{snap: snap}, PullRequest{
				Window:     Window{ChatID: "c", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "next"}},
				Connection: conn,
			})
		if err != nil {
			t.Fatal(err)
		}
		return payload
	}
	for _, preset := range []string{"balanced", "traditional"} {
		saved := leftover
		saved.Mode, saved.Preset = "simple", preset
		got, want := pull(saved), pull(ScrollBudgetConfig{Mode: "simple", Preset: preset})
		if !reflect.DeepEqual(got.Blocks, want.Blocks) || got.Budget.Targets != want.Budget.Targets ||
			got.RebuildTurns != want.RebuildTurns {
			t.Fatalf("%s: saved Advanced values changed the prompt", preset)
		}
		saved.Mode = "advanced"
		if reflect.DeepEqual(pull(saved).Blocks, want.Blocks) {
			t.Fatalf("%s: the same values do nothing in Advanced", preset)
		}
	}
}
