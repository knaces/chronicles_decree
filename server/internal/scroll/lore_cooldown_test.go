package scroll

import (
	"context"
	"fmt"
	"slices"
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

// Staying does not start the clock again, and writing a turn again, also after
// going back, gives what it gave the first time.
func TestLoreStayAcrossPulls(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	rumor := alwaysOnLore("1", "Rumor", "A rumor spreads.")
	rumor.Transient, rumor.Sticky, rumor.Cooldown = true, 1, 1
	pull := func(replies int) bool {
		var rows []Row
		for i := range replies {
			rows = append(rows, Row{ID: fmt.Sprintf("u%d", i), Position: 2 * i, Role: "user", Text: "go on"},
				Row{ID: fmt.Sprintf("a%d", i), Position: 2*i + 1, Role: "assistant", Text: "it goes on"})
		}
		snap := Snapshot{ChatLore: []lore.Entry{rumor}, Rows: rows}
		p, _ := pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "go on"}, ProfileScene)
		return len(p.LoreActivation.Transient) == 1
	}
	// Fires at 0, stays at 1, rests at 2, fires at 3.
	want := []bool{true, true, false, true, true, false, true}
	for _, start := range []int{0, 4, 2} {
		for replies := start; replies < len(want); replies++ {
			for range 2 {
				if got := pull(replies); got != want[replies] {
					t.Errorf("from %d, %d replies: placed %v, want %v", start, replies, got, want[replies])
				}
			}
		}
	}
}

// timedChat pulls prompts for a chat with one entry whose chance the test sets.
type timedChat struct {
	t    *testing.T
	eng  *ScrollEngine
	lore lore.Entry
	hit  bool
	rows []Row
}

func newTimedChat(t *testing.T, sticky, cooldown int) *timedChat {
	c := &timedChat{t: t}
	c.eng = newEngineForTest(newTestClock(), func() float64 {
		if c.hit {
			return 0
		}
		return 0.99
	})
	c.lore = alwaysOnLore("1", "Rumor", "A rumor spreads.")
	c.lore.TurnCount, c.lore.Transient = 0, true
	c.lore.Probability, c.lore.ProbabilitySet = 50, true
	c.lore.Sticky, c.lore.Cooldown = sticky, cooldown
	return c
}

func (c *timedChat) write(id, role, origin string) {
	position := 0
	if n := len(c.rows); n > 0 {
		position = c.rows[n-1].Position + 1
	}
	c.rows = append(c.rows, Row{ID: id, Position: position, Role: role, Origin: origin, Text: "go on"})
}

func (c *timedChat) drop(ids ...string) {
	c.rows = slices.DeleteFunc(slices.Clone(c.rows), func(r Row) bool { return slices.Contains(ids, r.ID) })
}

// pull reports whether the entry was placed for the speaker.
func (c *timedChat) pull(profile ProfileKind, speaker string, main Main, hit bool) bool {
	c.t.Helper()
	c.hit = hit
	req := PullRequest{Window: Window{ChatID: "c", Profile: profile, ScopeID: speaker, Main: main}, Connection: testConn(8192)}
	src := &memSource{snap: Snapshot{ChatLore: []lore.Entry{c.lore}, Rows: c.rows}}
	seen, err := c.eng.Preview(context.Background(), src, req)
	if err != nil {
		c.t.Fatal(err)
	}
	p, err := c.eng.Pull(context.Background(), src, req)
	if err != nil {
		c.t.Fatal(err)
	}
	placed := len(p.LoreActivation.Transient) == 1
	if (len(seen.LoreActivation.Transient) == 1) != placed {
		c.t.Error("the preview does not show what is sent")
	}
	return placed
}

// send is a new message with its reply, named by the turn.
func (c *timedChat) send(turn int, hit bool) bool {
	c.t.Helper()
	placed := c.pull(ProfileScene, "main", Main{Kind: MainText, Text: "go on"}, hit)
	c.write(fmt.Sprintf("u%d", turn), "user", "")
	c.write(fmt.Sprintf("a%d", turn), "assistant", "")
	return placed
}

func (c *timedChat) reroll(turn int, hit bool) bool {
	c.t.Helper()
	c.drop(fmt.Sprintf("a%d", turn))
	placed := c.pull(ProfileScene, "main", Main{Kind: MainTurnRefs, TurnIDs: []string{fmt.Sprintf("u%d", turn)}}, hit)
	c.write(fmt.Sprintf("a%d", turn), "assistant", "")
	return placed
}

// The reply that is kept never had the entry, so it neither stays nor rests.
func TestMissedRerollForgetsTheEarlierTry(t *testing.T) {
	for _, tc := range []struct {
		name             string
		sticky, cooldown int
		hit, want        bool // on the turn after
	}{
		{"stay", 1, 0, false, false},
		{"cooldown", 0, 1, true, true},
	} {
		for tries := 1; tries <= 2; tries++ {
			c := newTimedChat(t, tc.sticky, tc.cooldown)
			if !c.send(0, true) {
				t.Fatal("entry should fire")
			}
			for try := range tries {
				if hit := try < tries-1; c.reroll(0, hit) != hit {
					t.Fatal("the chance was not rolled again")
				}
			}
			if got := c.send(1, tc.hit); got != tc.want {
				t.Errorf("%s, %d rerolls: placed %v, want %v", tc.name, tries, got, tc.want)
			}
		}
	}
	// The other way round the reroll counts.
	c := newTimedChat(t, 0, 1)
	c.send(0, false)
	if !c.reroll(0, true) || c.send(1, true) {
		t.Error("an entry placed by the reroll does not rest")
	}
}

// Members of a turn share the state of their surface: one that misses leaves
// what another placed, and a second reply of the same member leaves its first.
func TestMissInASharedTurnKeepsOtherPlacements(t *testing.T) {
	ask := func(c *timedChat, member string, hit bool) bool {
		t.Helper()
		main := Main{Kind: MainTurnRefs, TurnIDs: []string{c.rows[len(c.rows)-1].ID}}
		return c.pull(ProfilePartyPiggyback, "party:"+member, main, hit)
	}
	start := func() *timedChat {
		c := newTimedChat(t, 0, 1)
		c.send(0, false)
		if !ask(c, "1", true) {
			t.Fatal("entry should fire")
		}
		return c
	}
	restsNext := func(c *timedChat) bool {
		c.send(1, false)
		return !ask(c, "1", true)
	}

	c := start()
	ask(c, "2", false) // at the same time, before the reply of 1 is a row
	if !restsNext(c) {
		t.Error("a member that missed erased what another placed")
	}

	c = start()
	c.write("p1", "assistant", "party")
	ask(c, "1", false)
	if !restsNext(c) {
		t.Error("a second reply erased what the first one had")
	}

	c = start()
	ask(c, "2", true)
	ask(c, "1", false)
	if !restsNext(c) {
		t.Error("a reroll erased what another member placed")
	}
	c = start()
	c.write("p1", "assistant", "party")
	ask(c, "2", true)
	c.drop("p1")
	ask(c, "1", false)
	c.write("p1b", "assistant", "party")
	ask(c, "2", false)
	if restsNext(c) {
		t.Error("the entry rests though both replies were written again without it")
	}
}

// A placement stays with its reply when other turns are deleted or moved.
func TestCooldownFollowsItsReply(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(c *timedChat)
		want   []bool // the turns after it
	}{
		{"nothing", func(*timedChat) {}, []bool{false, true}},
		{"earlier turn deleted", func(c *timedChat) { c.drop("u1", "a1") }, []bool{false, true}},
		{"all earlier turns deleted", func(c *timedChat) { c.drop("u0", "a0", "u1", "a1", "u2", "a2") }, []bool{false, true}},
		{"turn after it deleted", func(c *timedChat) { c.drop("u4", "a4") }, []bool{false, false, true}},
		{"its reply deleted", func(c *timedChat) { c.drop("u3", "a3") }, []bool{true}},
		{"later turn moved before it", func(c *timedChat) {
			c.rows = slices.Concat(c.rows[:2], c.rows[8:], c.rows[2:8])
			for i := range c.rows {
				c.rows[i].Position = i
			}
		}, []bool{false, false, true}},
	} {
		c := newTimedChat(t, 0, 2)
		for turn := range 5 {
			c.send(turn, turn == 3)
		}
		tc.change(c)
		for i, want := range tc.want {
			if got := c.send(5+i, true); got != want {
				t.Errorf("%s, turn %d after: placed %v, want %v", tc.name, i+1, got, want)
			}
		}
	}

	// Right after the turn, when no pull has seen its reply yet.
	c := newTimedChat(t, 0, 1)
	c.send(0, false)
	c.send(1, false)
	c.send(2, true)
	c.drop("u1", "a1")
	if c.send(3, true) || !c.send(4, true) {
		t.Error("the newest placement does not follow its reply")
	}

	// A party reply belongs to the main reply before it.
	c = newTimedChat(t, 0, 1)
	member := func(turn int, hit bool) bool {
		c.send(turn, false)
		placed := c.pull(ProfilePartyPiggyback, "party:1", Main{Kind: MainTurnRefs, TurnIDs: []string{fmt.Sprintf("a%d", turn)}}, hit)
		c.write(fmt.Sprintf("p%d", turn), "assistant", "party")
		return placed
	}
	member(0, false)
	member(1, false)
	member(2, true)
	c.drop("u0", "a0", "p0")
	if member(3, true) || !member(4, true) {
		t.Error("a party placement does not follow its turn")
	}
}
