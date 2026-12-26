package scroll

import (
	"context"
	"strconv"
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

// Lore a build had no room for waits for the next build. Lore that is new,
// edited, switched on or newly triggered joins before it.
func TestPassedOverLoreWaitsForRebuild(t *testing.T) {
	ctx := context.Background()
	big := func(id, name string) lore.Entry { return alwaysOnLore(id, name, strings.Repeat("a", 1100)) }
	small := func(id, name string) lore.Entry { return alwaysOnLore(id, name, "small") }
	// cap 1229: Big fits, Over (the same size) does not, and room is left.
	run := func(name string, start []lore.Entry, change func([]lore.Entry) []lore.Entry, message, want string) {
		t.Helper()
		eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
		snap := Snapshot{
			Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
			ChatLore: start,
		}
		src := &memSource{snap: snap}
		req := PullRequest{Window: Window{ChatID: name, Profile: ProfileScene, ScopeID: "main"}, Connection: testConn(8192)}
		built, err := eng.Pull(ctx, src, req)
		if err != nil {
			t.Fatal(err)
		}
		if len(built.LoreActivation.Dropped) != 1 || built.LoreActivation.Dropped[0] != "Over" {
			t.Fatalf("%s: dropped at build = %v, want [Over]", name, built.LoreActivation.Dropped)
		}
		snap.ChatLore = change(append([]lore.Entry(nil), start...))
		snap.Rows = append(snap.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: message})
		src.snap = snap
		p, err := eng.Pull(ctx, src, req)
		if err != nil {
			t.Fatal(err)
		}
		act := p.LoreActivation
		if got := strings.Join(act.Appends, ","); p.Rebuilt || got != want {
			t.Errorf("%s: rebuilt=%v appends=%q deferred=%v, want %q", name, p.Rebuilt, got, act.Deferred, want)
		}
		if want == "" && len(act.Deferred) != 0 {
			t.Errorf("%s: deferred = %v, want none", name, act.Deferred)
		}
	}

	same := func(in []lore.Entry) []lore.Entry { return in }
	off := small("3", "Off")
	off.Enabled = false
	base := []lore.Entry{big("1", "Big"), big("2", "Over")}

	run("unchanged", base, same, "next", "")
	run("edited", base, func(in []lore.Entry) []lore.Entry {
		in[1].Description = "short now"
		return in
	}, "next", "Over")
	run("new", base, func(in []lore.Entry) []lore.Entry {
		return append(in, small("3", "New"))
	}, "next", "New")
	run("switched on", append(append([]lore.Entry(nil), base...), off), func(in []lore.Entry) []lore.Entry {
		in[2].Enabled = true
		return in
	}, "next", "Off")
	run("triggered", append(append([]lore.Entry(nil), base...), keyedLore("3", "Gate", 1000, "small")),
		same, "the gate opens", "Gate")
}

// A small always-on entry that a build passed over leaves the append room to
// lore that triggers, and gets its chance again at the next build.
func TestPassedOverLoreLeavesAppendRoom(t *testing.T) {
	ctx := context.Background()
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	var entries []lore.Entry
	// Ten of these fill the cap down to exactly one entry's worth of append room.
	for i := 1; i <= 11; i++ {
		e := alwaysOnLore(strconv.Itoa(i), "N"+strconv.Itoa(i), strings.Repeat("n", 100))
		e.Priority = 10
		entries = append(entries, e)
	}
	entries = append(entries, keyedLore("20", "Gate", 1000, "x"))
	snap := Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}}, ChatLore: entries}
	src := &memSource{snap: snap}
	req := PullRequest{Window: Window{ChatID: "room", Profile: ProfileScene, ScopeID: "main"}, Connection: testConn(8192)}
	built, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatal(err)
	}
	passed := built.LoreActivation.Dropped
	if len(passed) != 1 {
		t.Fatalf("dropped = %v, want one entry", passed)
	}
	for i, text := range []string{"the gate opens", "and then", "more"} {
		snap.Rows = append(snap.Rows, Row{ID: string(rune('a' + i)), Position: 2 + i, Role: "user", Text: text})
		src.snap = snap
		p, err := eng.Pull(ctx, src, req)
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.Join(p.LoreActivation.Appends, ","); p.Rebuilt || got != "Gate" {
			t.Fatalf("turn %d: rebuilt=%v appends=%q, want Gate alone", i, p.Rebuilt, got)
		}
	}
	snap.ChatLore = append([]lore.Entry(nil), entries[1:]...)
	src.snap = snap
	rebuilt, err := eng.Pull(ctx, src, req)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(rebuilt.LoreActivation.Baked, ","); !rebuilt.Rebuilt || !strings.Contains(got, passed[0]) {
		t.Fatalf("rebuilt=%v baked=%q, want %s in", rebuilt.Rebuilt, got, passed[0])
	}
}
