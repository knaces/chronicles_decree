package scroll

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"chronicles-decree/server/internal/promptscope"
)

// exampleChat has a universe and two members with an example each.
func exampleChat(t *testing.T, mcw int, settings ExampleSettings) *stabilityChat {
	c := newStabilityChat(t, mcw, 0)
	c.src.snap.Scroll.Examples = settings
	c.src.snap.Card = &Card{Name: "Harbor", Example: "WORLD EXAMPLE"}
	c.src.snap.Characters = map[string]CharacterSheet{
		"mira": {ID: "mira", Name: "Mira", Example: "{{self}} EXAMPLE"},
		"tom":  {ID: "tom", Name: "Tom", Example: "{{self}} EXAMPLE"},
	}
	c.src.snap.Party = PartyRoster{Members: []PartyMember{{ID: "1", Name: "Mira", CharacterID: "mira"}, {ID: "2", Name: "Tom", CharacterID: "tom"}}}
	return c
}

func (c *stabilityChat) row(role, member, origin, text string) string {
	n := len(c.src.snap.Rows)
	id := fmt.Sprintf("x%d", n)
	c.src.snap.Rows = append(slices.Clone(c.src.snap.Rows), Row{ID: id, Position: n + 1, Role: role, Member: member, Origin: origin, Text: text})
	return id
}

func (c *stabilityChat) refs(profile ProfileKind, scope string, speakers []string, ids ...string) Payload {
	c.t.Helper()
	c.src.snap.PartyPrompts = PartyPrompts{Speakers: speakers, Post: "CLOSE"}
	p, err := c.eng.Pull(context.Background(), c.src, PullRequest{
		Window:     Window{ChatID: "chat1", Profile: profile, ScopeID: scope, Main: Main{Kind: MainTurnRefs, TurnIDs: ids}},
		Connection: c.conn,
	})
	if err != nil {
		c.t.Fatal(err)
	}
	return p
}

// layout shows the order of turns and examples, long texts by their first word.
func layout(p Payload) string {
	var out []string
	for _, b := range slices.Concat(p.Blocks, p.Main) {
		switch b.Source {
		case SourceCardExample:
			for _, name := range []string{"WORLD", "Mira", "Tom"} {
				if strings.Contains(b.Text, name+" EXAMPLE") {
					out = append(out, "["+name+"]")
				}
			}
		case SourceChatTurn, SourceTransientTurn:
			out = append(out, strings.Fields(b.Text)[0])
		}
	}
	return strings.Join(out, " ")
}

func wantLayout(t *testing.T, p Payload, want string) {
	t.Helper()
	if got := layout(p); got != want {
		t.Fatalf("layout = %s\nwant     %s", got, want)
	}
}

func TestExamplesStandBeforeTheFirstReply(t *testing.T) {
	c := exampleChat(t, 8192, ExampleSettings{})
	c.row("assistant", "", "greeting", "greeting")
	user := c.row("user", "", "", "u1")
	scene := c.refs(ProfileScene, "main", nil, user)
	wantLayout(t, scene, "[WORLD] greeting u1")
	reply := c.row("assistant", "", "", "a1")

	mira := c.refs(ProfilePartyPiggyback, "party:1", []string{"1"}, reply)
	wantLayout(t, mira, "[WORLD] greeting u1 a1 [Mira]")
	if mira.PrefixHash != scene.PrefixHash {
		t.Fatal("the member's example changed the shared prefix")
	}
	// Another version of the same reply reads the same prompt.
	if again := c.refs(ProfilePartyPiggyback, "party:1", []string{"1"}, reply); layout(again) != layout(mira) {
		t.Fatalf("second try = %s", layout(again))
	}
	m1 := c.row("assistant", "1", "party", "m1")
	tom := c.refs(ProfilePartyPiggyback, "party:2", []string{"2"}, reply, m1)
	wantLayout(t, tom, "[WORLD] greeting u1 a1 [Mira] m1 [Tom]")
	c.row("assistant", "2", "party", "t1")

	user = c.row("user", "", "", "u2")
	next := c.refs(ProfileScene, "main", nil, user)
	wantLayout(t, next, "[WORLD] greeting u1 a1 [Mira] m1 [Tom] t1 u2")
	if next.Rebuilt {
		t.Fatal("the examples cost a rebuild")
	}
	reply = c.row("assistant", "", "", "a2")
	wantLayout(t, c.refs(ProfilePartyPiggyback, "party:1", []string{"1"}, reply), "[WORLD] greeting u1 a1 [Mira] m1 [Tom] t1 u2 a2")
	// A call with a prompt of its own has only the examples of whom it writes.
	wantLayout(t, c.refs(ProfilePartyShort, "party:1", []string{"1"}, reply), "greeting u1 a1 [Mira] m1 t1 u2 a2")
	// A restart changes nothing.
	c.eng = newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	wantLayout(t, c.refs(ProfilePartyPiggyback, "party:1", []string{"1"}, reply), "[WORLD] greeting u1 a1 [Mira] m1 [Tom] t1 u2 a2")
}

func TestExamplesWhereEveryMessageIsATurn(t *testing.T) {
	c := exampleChat(t, 8192, ExampleSettings{})
	c.src.snap.Settings.Grouping = GroupingMessages
	last := c.row("user", "", "", "u1")
	for i, call := range []struct {
		profile         ProfileKind
		member, want    string
		origin, scopeID string
	}{
		{ProfilePartyPiggyback, "1", "[WORLD] u1 [Mira]", "party", "party:1"},
		{ProfilePartyPiggyback, "2", "[WORLD] u1 [Mira] r0 [Tom]", "party", "party:2"},
		{ProfileUniverseParty, "", "[WORLD] u1 [Mira] r0 [Tom] r1", "universe", "universe:user"},
		{ProfilePartyPiggyback, "1", "[WORLD] u1 [Mira] r0 [Tom] r1 r2", "party", "party:1"},
	} {
		wantLayout(t, c.refs(call.profile, call.scopeID, []string{call.member}, last), call.want)
		last = c.row("assistant", call.member, call.origin, fmt.Sprintf("r%d", i))
	}
}

// play writes turns of about 100 tokens and returns the replies whose prompt
// had the world's example, and those where one was new at the end.
func (c *stabilityChat) play(turns int) (shown, added []int) {
	c.t.Helper()
	for i := range turns {
		user := c.row("user", "", "", fmt.Sprintf("u%d", i))
		p := c.refs(ProfileScene, "main", nil, user)
		if n := strings.Count(layout(p), "[WORLD]"); n > 0 {
			shown = append(shown, i)
			if n > 1 && p.Rebuilt {
				c.t.Fatalf("turn %d: rebuilt with %d copies", i, n)
			}
		}
		if strings.HasSuffix(layout(p), fmt.Sprintf("[WORLD] u%d", i)) {
			added = append(added, i)
		}
		c.row("assistant", "", "", fmt.Sprintf("a%d ", i)+strings.Repeat("walk ", 20))
	}
	return shown, added
}

func TestExampleModesOverALongChat(t *testing.T) {
	const turns, size = 60, 1500
	run := func(settings ExampleSettings) (shown, added []int) {
		return exampleChat(t, size, settings).play(turns)
	}
	once, _ := run(ExampleSettings{Mode: ExampleOnce})
	if n := len(once); n < 3 || n > 20 || once[n-1] != n-1 {
		t.Fatalf("once: shown at %v", once)
	}
	if always, _ := run(ExampleSettings{Mode: ExampleAlways}); len(always) != turns {
		t.Fatalf("always: shown at %v", always)
	}
	// Reminders come one context size of story apart, well after the last copy left.
	shown, added := run(ExampleSettings{Mode: ExamplePeriodic})
	if len(added) < 3 || len(shown) == turns {
		t.Fatalf("periodic: added at %v, shown at %v", added, shown)
	}
	for i := 1; i < len(added); i++ {
		if gap := added[i] - added[i-1]; gap < 13 || gap > 15 || slices.Contains(shown, added[i]-1) {
			t.Fatalf("periodic: added at %v, shown at %v", added, shown)
		}
	}
	if _, added = run(ExampleSettings{Mode: ExamplePeriodic, Turns: 25}); !slices.Equal(added, []int{0, 25, 50}) {
		t.Fatalf("every 25 turns: added at %v", added)
	}
}

// A member that comes back after a long absence has no message of its own in
// the prompt, so its example is there again, without the reminders of others.
func TestAReturningMemberGetsItsExampleAgain(t *testing.T) {
	c := exampleChat(t, 1500, ExampleSettings{})
	answer := func(text string) Payload {
		reply := c.src.snap.Rows[len(c.src.snap.Rows)-1].ID
		p := c.refs(ProfilePartyPiggyback, "party:1", []string{"1"}, reply)
		c.row("assistant", "1", "party", text)
		return p
	}
	c.play(1)
	answer("m1")
	c.play(4)
	if p := answer("m2"); strings.HasSuffix(layout(p), "[Mira]") {
		t.Fatalf("after a short pause: %s", layout(p))
	}
	c.play(30)
	if p := answer("m3"); !strings.HasSuffix(layout(p), "[Mira]") || strings.Contains(layout(p), "[WORLD]") {
		t.Fatalf("after a long pause: %s", layout(p))
	}
}

func TestAChangedExampleReplacesTheSentOne(t *testing.T) {
	c := exampleChat(t, 8192, ExampleSettings{})
	c.play(3)
	c.src.snap.Card = &Card{Name: "Harbor", Example: "NEW EXAMPLE"}
	p := c.refs(ProfileScene, "main", nil, c.row("user", "", "", "next"))
	text := reusable(p)
	if !p.Rebuilt || p.Build.Reason != BuildSettings || strings.Contains(text, "WORLD") || strings.Count(text, "NEW EXAMPLE") != 1 {
		t.Fatalf("rebuilt=%v:\n%s", p.Rebuilt, text)
	}
}

func TestPicturePromptsHaveNoExamples(t *testing.T) {
	c := exampleChat(t, 8192, ExampleSettings{Mode: ExampleAlways})
	c.play(3)
	if p := c.pullAs(ProfileImageTextgen, "image", Main{}); strings.Contains(layout(p), "[") {
		t.Fatal(layout(p))
	}
}

// State is optional and an example is not: where both fit alone but not
// together, state gives way, the least important first.
func TestExtensionStateMakesRoomForAnExample(t *testing.T) {
	c := exampleChat(t, 400, ExampleSettings{})
	user := c.row("user", "", "", "u1")
	state := func(high, low int) {
		c.src.snap.Extensions = &ExtensionSnapshot{
			Definitions: []ExtensionDefinition{
				{ExtUID: "high", Name: "High", Enabled: true, Surfaces: promptscope.All()},
				{ExtUID: "low", Name: "Low", Enabled: true, BudgetPriority: 10, Surfaces: promptscope.All()},
			},
			Records: []ExtensionRecord{
				{ExtUID: "high", Namespace: "s", Entry: "a", ValueJSON: strings.Repeat("H", high)},
				{ExtUID: "low", Namespace: "s", Entry: "b", ValueJSON: strings.Repeat("L", low)},
			},
		}
	}
	for _, tc := range []struct {
		high, low int
		want      string
	}{{20, 20, "high low"}, {20, 200, "high"}, {260, 20, ""}} {
		state(tc.high, tc.low)
		c.src.snap.Card.Example = "WORLD EXAMPLE"
		// The second pull reads the prompt the first one built.
		for pull := range 2 {
			p := c.refs(ProfileScene, "main", nil, user)
			wantLayout(t, p, "[WORLD] u1")
			var kept []string
			for _, b := range blocksBySource(p.Blocks, SourceExtensionState) {
				kept = append(kept, b.Name)
			}
			if got := strings.Join(kept, " "); got != tc.want {
				t.Fatalf("state %d+%d, pull %d: kept %q, want %q", tc.high, tc.low, pull, got, tc.want)
			}
			if warned := strings.Contains(strings.Join(p.Warnings, " "), "extension state trimmed"); warned != (tc.want != "high low") {
				t.Fatalf("state %d+%d, pull %d: warnings %v", tc.high, tc.low, pull, p.Warnings)
			}
			if p.TotalTokens > 400 {
				t.Fatalf("state %d+%d, pull %d: %d tokens", tc.high, tc.low, pull, p.TotalTokens)
			}
		}
		c.src.snap.Card.Example = ""
		if p := c.refs(ProfileScene, "main", nil, user); len(blocksBySource(p.Blocks, SourceExtensionState)) != 2 {
			t.Fatalf("state %d+%d does not fit without the example", tc.high, tc.low)
		}
	}
}

// Where an example belongs in a long chat is found without counting the
// tokens of every message again.
func TestExamplesDoNotCountTheWholeChat(t *testing.T) {
	countsOfOldRow := func(mode ExampleMode) (n int) {
		c := exampleChat(t, 1500, ExampleSettings{Mode: mode})
		c.play(40)
		old := c.src.snap.Rows[4].Text
		c.conn.Tokenizer = countingTokenizer{c.conn.Tokenizer, func(text string) {
			if text == old {
				n++
			}
		}}
		c.refs(ProfileScene, "main", nil, c.row("user", "", "", "next"))
		return n
	}
	// ExampleAlways never asks how much story has passed.
	if once, always := countsOfOldRow(ExampleOnce), countsOfOldRow(ExampleAlways); once != always {
		t.Fatalf("an old message is counted %d times, without the question %d times", once, always)
	}
}

type countingTokenizer struct {
	Tokenizer
	saw func(string)
}

func (c countingTokenizer) Count(text string) int {
	c.saw(text)
	return c.Tokenizer.Count(text)
}
