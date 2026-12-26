package scroll

import (
	"context"
	"fmt"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func TestLoreCooldownAcrossPulls(t *testing.T) {
	ctx := context.Background()
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	rumor := alwaysOnLore("1", "Rumor", "A rumor spreads.")
	rumor.Transient, rumor.Cooldown, rumor.IgnoreBudget = true, 2, true
	rowsFor := func(replies int) []Row {
		var rows []Row
		for i := 0; i <= replies; i++ {
			rows = append(rows, Row{ID: fmt.Sprintf("u%d", i), Position: 2 * i, Role: "user", Text: "go on"})
			if i < replies {
				rows = append(rows, Row{ID: fmt.Sprintf("a%d", i), Position: 2*i + 1, Role: "assistant", Text: "it goes on"})
			}
		}
		return rows
	}
	src := &memSource{snap: Snapshot{ChatLore: []lore.Entry{rumor}}}
	req := PullRequest{Window: Window{ChatID: "c", Profile: ProfileScene, ScopeID: "main"}, Connection: testConn(8192)}
	placed := func(p Payload, err error) bool {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return len(p.LoreActivation.Transient) == 1
	}
	pull := func(replies int) bool {
		src.snap.Rows = rowsFor(replies)
		return placed(eng.Pull(ctx, src, req))
	}

	// A preview never starts a cooldown.
	src.snap.Rows = rowsFor(0)
	if !placed(eng.Preview(ctx, src, req)) || !pull(0) {
		t.Fatal("entry should fire on the first turn")
	}
	if !pull(0) {
		t.Fatal("a regenerate of the placing turn must see the same lore")
	}
	if pull(1) {
		t.Fatal("entry fired inside its cooldown")
	}
	// A rebuild keeps the cooldown; another surface has its own.
	eng.ApplyChange(ctx, Change{ChatID: "c", Kind: ChangeKind("rebuild-everything")})
	if pull(2) {
		t.Fatal("a rebuild cleared the cooldown")
	}
	party := req
	party.Window.Profile, party.Window.ScopeID = ProfilePartyPiggyback, "party:1"
	if !placed(eng.Pull(ctx, src, party)) {
		t.Fatal("party surface shares the scene cooldown")
	}
	if !pull(3) {
		t.Fatal("entry stayed out after its cooldown")
	}
	// Going back to a turn decides it as the first time: the placement at 3 is
	// gone, the one at 0 still holds.
	if pull(1) || pull(2) || !pull(3) || !pull(3) || pull(4) {
		t.Fatal("cooldown does not follow deleted turns")
	}
	if !pull(0) || pull(1) {
		t.Fatal("cooldown does not start over at the first turn")
	}
	eng.ForgetChat("c")
	if len(eng.cooldowns) != 0 {
		t.Fatal("ForgetChat kept cooldown state")
	}
}
