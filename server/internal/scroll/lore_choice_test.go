package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func keyedLore(id, name string, priority int, text string) lore.Entry {
	return lore.Entry{
		Home: lore.HomeChat, ID: id, Name: name, Enabled: true, Description: text,
		Scope: defaultLoreScope(), TurnType: lore.TurnAny,
		Keywords: []string{"gate"}, Priority: priority,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
	}
}

// Always-on lore that fills the cap keeps a triggered entry waiting mid-chat;
// the next rebuild chooses by priority, so the triggered entry gets in.
func TestWaitingLoreBeatsLowerPriorityAlwaysOnAtRebuild(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192) // cap 1229
	var always []lore.Entry
	for _, id := range []string{"1", "2", "3", "4", "5", "6"} {
		e := alwaysOnLore(id, "Always"+id, strings.Repeat("a", 170))
		e.Priority = 500
		always = append(always, e)
	}
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: append(always, keyedLore("9", "Gate", 10, strings.Repeat("g", 170))),
	}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-wait", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
		t.Fatal(err)
	}
	snap.Rows = append(snap.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: "the gate opens"})
	src.snap = snap
	waiting, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatal(err)
	}
	if act := waiting.LoreActivation; waiting.Rebuilt || strings.Join(act.Deferred, ",") != "Gate" {
		t.Fatalf("rebuilt=%v deferred=%v, want Gate waiting", waiting.Rebuilt, act.Deferred)
	}
	eng.ApplyChange(ctx, Change{ChatID: win.ChatID, Kind: ChangeSettings})
	rebuilt, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatal(err)
	}
	act := rebuilt.LoreActivation
	if len(act.Baked) == 0 || act.Baked[0] != "Gate" || len(act.Dropped) != 1 || !strings.HasPrefix(act.Dropped[0], "Always") {
		t.Fatalf("baked=%v dropped=%v, want Gate in and one always-on entry out", act.Baked, act.Dropped)
	}
}

// Entries added in one turn are chosen with ignore_budget first, then placed by
// priority.
func TestAppendedLoreIsPlacedByPriority(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192)
	forced := keyedLore("1", "Forced", 900, strings.Repeat("f", 400))
	forced.IgnoreBudget = true
	snap := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{forced,
			keyedLore("2", "First", 10, "short"), keyedLore("3", "Big", 20, strings.Repeat("b", 400))},
	}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-place", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
		t.Fatal(err)
	}
	snap.Rows = append(snap.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: "the gate opens"})
	src.snap = snap
	p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatal(err)
	}
	act := p.LoreActivation
	if p.Rebuilt || strings.Join(act.Appends, ",") != "First,Forced" || strings.Join(act.Deferred, ",") != "Big" {
		t.Fatalf("rebuilt=%v appends=%v deferred=%v, want First,Forced and Big waiting", p.Rebuilt, act.Appends, act.Deferred)
	}
}
