package scroll

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/promptscope"
)

// pullAs pulls the chat as another call of the same turn.
func (c *stabilityChat) pullAs(profile ProfileKind, scope string, main Main) Payload {
	c.t.Helper()
	p, err := c.eng.Pull(context.Background(), c.src, PullRequest{
		Window:     Window{ChatID: "chat1", Profile: profile, ScopeID: scope, Main: main},
		Connection: c.conn,
	})
	if err != nil {
		c.t.Fatal(err)
	}
	return p
}

func (c *stabilityChat) answerLast() Main {
	rows := c.src.snap.Rows
	return Main{Kind: MainTurnRefs, TurnIDs: []string{rows[len(rows)-1].ID}}
}

func TestPartyCallsReadThePrefixTheSceneSent(t *testing.T) {
	c := newStabilityChat(t, 8192, 4, keywordLore("1", "gate", "Gate lore."), keywordLore("2", "tower", "Tower lore."))
	c.send("open the gate")
	c.commit("open the gate", "it opens")
	for i := 0; i < 5; i++ {
		c.send("walk on")
		c.commit("walk on", "you walk")
	}
	scene := c.send("climb the tower")
	c.commit("climb the tower", "you climb")

	// The members' first calls: the gate no longer triggers, the tower does.
	for _, scope := range []string{"party:1", "party:2"} {
		p := c.pullAs(ProfilePartyPiggyback, scope, c.answerLast())
		if p.PrefixHash != scene.PrefixHash || !strings.HasPrefix(reusable(p), reusable(scene)) {
			t.Fatalf("%s does not extend the scene prompt:\n%s\n---\n%s", scope, reusable(scene), reusable(p))
		}
		if !p.Cached {
			t.Fatalf("%s rebuilt a prefix that was already sent", scope)
		}
	}
	if p := c.pullAs(ProfileUniverseParty, "universe:1", c.answerLast()); p.PrefixHash != scene.PrefixHash {
		t.Fatal("a universe reaction rebuilt its own prefix")
	}
}

func TestPartyCallsKeepTheirOwnPrefixWhenContentDiffers(t *testing.T) {
	userOnly := keywordLore("1", "gate", "Secret gate lore.")
	userOnly.Surfaces = promptscope.Set{promptscope.User}
	c := newStabilityChat(t, 8192, 4, userOnly)
	scene := c.send("open the gate")
	c.commit("open the gate", "it opens")
	if !strings.Contains(reusable(scene), "Secret gate lore.") {
		t.Fatal("setup: scene has no lore")
	}
	if p := c.pullAs(ProfilePartyPiggyback, "party:1", c.answerLast()); strings.Contains(reusable(p), "Secret gate lore.") {
		t.Fatal("user-only lore reached a party member")
	}
}

// withMembers gives the chat Mira and Tom, each with instructions of their own.
func (c *stabilityChat) withMembers() {
	sheet := func(name string) CharacterSheet {
		return CharacterSheet{
			Name:             name,
			Instructions:     []Instruction{{Name: "voice", Text: name + " RULE", DefaultToggle: true}},
			PostInstructions: []Instruction{{Name: "end", Text: name + " POST", DefaultToggle: true}},
		}
	}
	c.src.snap.Characters = map[string]CharacterSheet{"mira": sheet("Mira"), "tom": sheet("Tom")}
	c.src.snap.Party = PartyRoster{Members: []PartyMember{{ID: "1", Name: "Mira", CharacterID: "mira"}, {ID: "2", Name: "Tom", CharacterID: "tom"}}}
}

func (c *stabilityChat) pullFor(profile ProfileKind, scope string, speakers ...string) Payload {
	c.t.Helper()
	c.src.snap.PartyPrompts = PartyPrompts{Speakers: speakers, Pre: "WRITE", Post: "CLOSE"}
	c.src.snap.UniversePrompts.Reactions = "WRITE"
	return c.pullAs(profile, scope, c.answerLast())
}

// tailTexts is what follows the history.
func tailTexts(p Payload) string {
	var out []string
	for _, b := range p.Blocks[len(p.Blocks)-tailLen(p):] {
		out = append(out, strings.ReplaceAll(b.Text, "\n\n", " "))
	}
	return strings.Join(out, "|")
}

func tailLen(p Payload) int {
	n := 0
	for i := len(p.Blocks) - 1; i >= 0 && p.Blocks[i].Source != SourceChatTurn && p.Blocks[i].Source != SourceTransientTurn; i-- {
		n++
	}
	return n
}

func TestOwnInstructionsLeaveTheStorysPrefixAlone(t *testing.T) {
	c := newStabilityChat(t, 8192, 4)
	c.withMembers()
	c.src.snap.Card = &Card{Name: "Harbor", Instructions: []Instruction{
		{Name: "world", Text: "WORLD", DefaultToggle: true},
		{Name: "acting", Text: "ACTING", DefaultToggle: true, Scope: promptscope.Set{promptscope.Party}},
	}}
	scene := c.send("open the gate")
	if text := reusable(scene); strings.Contains(text, "ACTING") || !strings.Contains(text, "Tom RULE") {
		t.Fatalf("the story's prefix = %s", text)
	}
	c.commit("open the gate", "it opens")
	for _, tc := range []struct {
		profile  ProfileKind
		scope    string
		speakers []string
		tail     string
	}{
		{ProfilePartyPiggyback, "party:1", []string{"1"}, "ACTING|# Mira Mira RULE|WRITE|# Mira Mira POST|CLOSE"},
		{ProfilePartyPiggyback, "party:group", []string{"1", "2"}, "ACTING|# Mira Mira RULE|# Tom Tom RULE|WRITE|# Mira Mira POST|# Tom Tom POST|CLOSE"},
		{ProfileUniverseParty, "universe:party:2", []string{"2"}, "# Tom Tom RULE|WRITE|# Tom Tom POST"},
	} {
		p := c.pullFor(tc.profile, tc.scope, tc.speakers...)
		if p.PrefixHash != scene.PrefixHash || !p.Cached || !strings.HasPrefix(reusable(p), reusable(scene)) {
			t.Errorf("%s does not extend the story's prompt:\n%s", tc.scope, reusable(p))
		}
		if got := tailTexts(p); got != tc.tail {
			t.Errorf("%s tail = %s, want %s", tc.scope, got, tc.tail)
		}
	}
	// A specialized call has a prompt of its own, without the story's.
	p := c.pullFor(ProfilePartyShort, "party:1", "1")
	if got := tailTexts(p); got != "# Mira Mira RULE|# Mira Mira POST|CLOSE" || p.PrefixHash == scene.PrefixHash {
		t.Errorf("specialized tail = %s", got)
	}
}

// The facts of the members a reaction answers differ from call to call, so they
// follow the history: before it, every change of who spoke would lose the cache.
func TestReactionsKeepTheHistoryWhateverWhoSpoke(t *testing.T) {
	c := newStabilityChat(t, 8192, 4)
	c.withMembers()
	scene := c.send("open the gate")
	c.commit("open the gate", "it opens")
	for _, name := range []string{"Mira", "Tom"} {
		c.src.snap.PartyPrompts.Members = []MemberFacts{{Name: name, More: []string{"Personality: dry"}}}
		p := c.pullAs(ProfileUniverseParty, "universe:party:group", c.answerLast())
		if !strings.HasPrefix(reusable(p), reusable(scene)) {
			t.Errorf("the reaction to %s does not extend the story's prompt:\n%s", name, reusable(p))
		}
		if tail := tailTexts(p); !strings.Contains(tail, "Name: "+name) {
			t.Errorf("%s is missing at the end: %s", name, tail)
		}
	}
}

func TestAnInstructionWithheldFromThePartySplitsThePrefix(t *testing.T) {
	c := newStabilityChat(t, 8192, 4)
	c.withMembers()
	c.src.snap.Card = &Card{Name: "Harbor", Instructions: []Instruction{
		{Name: "narrator", Text: "NARRATOR", DefaultToggle: true, Scope: promptscope.Set{promptscope.User, promptscope.Universe}},
	}}
	scene := c.send("open the gate")
	c.commit("open the gate", "it opens")
	mira, tom := c.pullFor(ProfilePartyPiggyback, "party:1", "1"), c.pullFor(ProfilePartyPiggyback, "party:2", "2")
	if text := reusable(mira); strings.Contains(text, "NARRATOR") || strings.Contains(text, "RULE") {
		t.Fatalf("Mira's prefix = %s", text)
	}
	if mira.PrefixHash != tom.PrefixHash {
		t.Fatal("the members do not share a prefix")
	}
	if p := c.pullFor(ProfileUniverseParty, "universe:party:1", "1"); p.PrefixHash != scene.PrefixHash {
		t.Fatal("the world may read the narrator, so it shares the story's prefix")
	}
}

// A member on a provider of its own pauses for many turns: the next call adds
// every turn since, once and in order, behind what it sent before.
func TestAMemberWithItsOwnPrefixCatchesUp(t *testing.T) {
	for _, gone := range []bool{false, true} {
		clock := newTestClock()
		c := newStabilityChat(t, 8192, 3)
		c.eng = newEngineForTest(clock, func() float64 { return 0.5 })
		c.withMembers()
		story := c.conn
		c.conn.ProviderIdentity, c.conn.CacheGoneSecs = "prov-b", 480
		own := c.conn
		first := c.pullFor(ProfilePartyShort, "party:1", "1")
		c.conn = story
		for _, text := range []string{"one", "two", "three", "four"} {
			clock.Advance(100 * time.Second) // 400 s in all
			c.send(text)
			c.commit(text, "reply "+text)
		}
		if gone {
			clock.Advance(100 * time.Second)
		}
		c.conn = own
		next := c.pullFor(ProfilePartyShort, "party:1", "1")
		if next.Rebuilt != gone || (gone && next.Build.Reason != BuildExpired) {
			t.Fatalf("gone=%v: rebuilt=%v %+v", gone, next.Rebuilt, next.Build)
		}
		if !gone && !strings.HasPrefix(reusable(next), strings.TrimSuffix(reusable(first), "\n")) {
			t.Fatalf("the sent prompt changed:\n%s\n---\n%s", reusable(first), reusable(next))
		}
		var turns []string
		for _, b := range next.Blocks {
			turns = append(turns, b.Text)
		}
		want := "one|reply one|two|reply two|three|reply three|four|reply four"
		if got := strings.Join(turns, "|"); strings.Count(got, want) != 1 || strings.Count(got, "reply two") != 1 {
			t.Fatalf("gone=%v: turns = %s", gone, got)
		}
	}
}

// Another call that sent the same prefix keeps it alive at the provider.
func TestAPrefixUsedByTheStoryIsNotGone(t *testing.T) {
	clock := newTestClock()
	c := newStabilityChat(t, 8192, 3)
	c.eng = newEngineForTest(clock, func() float64 { return 0.5 })
	c.conn.CacheGoneSecs = 480
	c.send("one")
	c.commit("one", "reply")
	c.pullFor(ProfilePartyPiggyback, "party:1", "1")
	clock.Advance(400 * time.Second)
	c.send("two")
	c.commit("two", "reply")
	clock.Advance(400 * time.Second)
	if c.pullFor(ProfilePartyPiggyback, "party:1", "1").Rebuilt {
		t.Fatal("the member rebuilt a prefix the story used 400 s ago")
	}
}
