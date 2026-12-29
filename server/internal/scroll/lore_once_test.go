package scroll

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

type onceChat struct {
	t    *testing.T
	eng  *ScrollEngine
	src  *memSource
	snap Snapshot
	req  PullRequest
}

func newOnceChat(t *testing.T, entries ...lore.Entry) *onceChat {
	for i := range entries {
		entries[i].Ref = "chat:" + entries[i].Name
	}
	return &onceChat{
		t: t, eng: newEngineForTest(newTestClock(), func() float64 { return 0.5 }), src: &memSource{},
		snap: Snapshot{ChatLore: entries, Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hello"}}},
		req:  PullRequest{Window: Window{ChatID: "once", Profile: ProfileScene, ScopeID: "main"}, Connection: testConn(32768)},
	}
}

// pull builds the prompt for main and checks how often each text is in it, how
// many updated copies there are, and whether it was a rebuild.
func (c *onceChat) pull(step string, main Main, rebuilt bool, updates int, want map[string]int) {
	c.t.Helper()
	c.src.snap = c.snap
	c.src.snap.ChatLore = append([]lore.Entry(nil), c.snap.ChatLore...)
	c.req.Window.Main = main
	p, err := c.eng.Pull(context.Background(), c.src, c.req)
	if err != nil {
		c.t.Fatalf("%s: %v", step, err)
	}
	if p.Rebuilt != rebuilt {
		c.t.Errorf("%s: rebuilt = %v, want %v", step, p.Rebuilt, rebuilt)
	}
	for text, n := range want {
		if got := timesInPrompt(p, text); got != n {
			c.t.Errorf("%s: %q is in the prompt %d times, want %d", step, text, got, n)
		}
	}
	if got := timesInPrompt(p, "(Updated"); got != updates {
		c.t.Errorf("%s: %d updated copies, want %d", step, got, updates)
	}
}

func (c *onceChat) add(role, text string) {
	n := len(c.snap.Rows) + 1
	c.snap.Rows = append(c.snap.Rows, Row{ID: fmt.Sprintf("r%d", n), Position: n, Role: role, Text: text})
}

func (c *onceChat) turn(step, text string, rebuilt bool, updates int, want map[string]int) {
	c.t.Helper()
	c.pull(step, Main{Kind: MainText, Text: text}, rebuilt, updates, want)
	c.add("user", text)
	c.add("assistant", "ok")
}

func (c *onceChat) rebuild() {
	c.eng.ApplyChange(context.Background(), Change{ChatID: "once", Kind: ChangeSettings})
}

func onceEntries() []lore.Entry {
	always := alwaysOnLore("1", "Always", "ALWAYS-1")
	always.TurnCount, always.Keywords = 0, []string{"gate"}
	always.TurnCount = 1
	forced := keyedLore("3", "Forced", 1000, "FORCED-1")
	forced.IgnoreBudget = true
	tail := keyedLore("4", "Tail", 1000, "TAIL-1")
	tail.Transient = true
	return []lore.Entry{always, keyedLore("2", "Keyed", 1000, "KEYED-1"), forced, tail}
}

// Lore that is baked or was appended is not sent again when it triggers again,
// by any trigger, after swipes and removed replies, or after a rebuild.
func TestLoreIsSentOnce(t *testing.T) {
	c := newOnceChat(t, onceEntries()...)
	all := map[string]int{"ALWAYS-1": 1, "KEYED-1": 1, "FORCED-1": 1, "TAIL-1": 1}
	c.turn("quiet", "hello", true, 0, map[string]int{"ALWAYS-1": 1, "KEYED-1": 0, "FORCED-1": 0, "TAIL-1": 0})
	c.turn("trigger", "the gate", false, 0, all)
	c.turn("trigger again", "the gate, the gate", false, 0, all)

	last := c.snap.Rows[len(c.snap.Rows)-2]
	kept := c.snap.Rows
	c.pull("swipe", Main{Kind: MainTurnRefs, TurnIDs: []string{last.ID}}, false, 0, all)
	c.pull("swipe again", Main{Kind: MainTurnRefs, TurnIDs: []string{last.ID}}, false, 0, all)
	c.snap.Rows = append([]Row(nil), kept...)
	c.snap.Rows[len(c.snap.Rows)-1].Text = "edited: the gate"
	c.eng.ApplyChange(context.Background(), Change{ChatID: "once", Kind: ChangeEdited, RefID: c.snap.Rows[len(c.snap.Rows)-1].ID})
	c.turn("edited reply", "the gate", false, 0, all)

	// The turns that triggered the lore are deleted, then it triggers again.
	c.eng.ApplyChange(context.Background(), Change{ChatID: "once", Kind: ChangeDeleted, OldestTouched: c.snap.Rows[3].ID})
	c.snap.Rows = c.snap.Rows[:3]
	c.turn("after delete", "the gate", false, 0, all)

	c.rebuild()
	c.turn("rebuild", "the gate", true, 0, all)
	c.turn("after rebuild", "the gate", false, 0, all)
	c.eng = newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	c.turn("restart", "the gate", true, 0, all)
	c.turn("after restart", "the gate", false, 0, all)
}

// Only a changed text is sent again, as one updated copy for each message it
// changed before; a rebuild leaves the newest text alone.
func TestEditedLoreIsSentAsUpdate(t *testing.T) {
	for i, name := range []string{"ALWAYS", "KEYED", "FORCED"} {
		c := newOnceChat(t, onceEntries()...)
		text := func(n int) string { return fmt.Sprintf("%s-%d", name, n) }
		set := func(n int) { c.snap.ChatLore[i].Description = text(n) }
		counts := func(one, two, three int) map[string]int {
			return map[string]int{text(1): one, text(2): two, text(3): three}
		}
		c.turn("quiet", "hello", true, 0, nil)
		c.turn(name+" sent", "the gate", false, 0, counts(1, 0, 0))

		set(2)
		set(1)
		c.turn(name+" reverted before sending", "the gate", false, 0, counts(1, 0, 0))
		c.snap.ChatLore[i].Priority = 5
		c.snap.ChatLore[i].TurnCount, c.snap.ChatLore[i].Keywords = 0, []string{"gate", "door"}
		c.turn(name+" settings only", "the gate", false, 0, counts(1, 0, 0))

		set(2)
		c.turn(name+" edited", "the gate", false, 1, counts(1, 1, 0))
		c.rebuild()
		c.turn(name+" rebuilt", "the gate", true, 0, counts(0, 1, 0))

		set(3)
		c.turn(name+" edited again", "the gate", false, 1, counts(0, 1, 1))
		set(1)
		c.turn(name+" second edit before a rebuild", "the gate", false, 2, counts(1, 1, 1))
		set(3)
		set(2)
		c.turn(name+" back to the text sent first", "the gate", false, 3, counts(1, 2, 1))
		c.turn(name+" no edit", "the gate", false, 3, counts(1, 2, 1))

		// Swiping the same message replaces its update: nothing follows it yet.
		user := Main{Kind: MainTurnRefs, TurnIDs: []string{c.snap.Rows[len(c.snap.Rows)-2].ID}}
		set(3)
		c.pull(name+" edit, swipe", user, false, 4, counts(1, 2, 2))
		set(1)
		c.pull(name+" edit, swipe again", user, false, 4, counts(2, 2, 1))
		set(2)
		c.pull(name+" undo, swipe", user, false, 3, counts(1, 2, 1))
		c.rebuild()
		c.turn(name+" newest only", "the gate", true, 0, counts(0, 1, 0))
	}
}

func TestLoreSwitchedBetweenTransientAndNormal(t *testing.T) {
	c := newOnceChat(t, onceEntries()...)
	once := map[string]int{"KEYED-1": 1, "TAIL-1": 1}
	c.turn("quiet", "hello", true, 0, nil)
	c.turn("trigger", "the gate", false, 0, once)
	c.snap.ChatLore[1].Transient = true
	c.turn("to transient", "the gate", true, 0, once)
	c.turn("stays", "the gate", false, 0, once)
	c.snap.ChatLore[1].Transient = false
	c.turn("to normal", "the gate", false, 0, once)
	c.turn("stays normal", "the gate", false, 0, once)
}

// Every call of a turn builds its own prompt; each has the entry once.
func TestLoreOncePerPartyCall(t *testing.T) {
	c := newOnceChat(t, onceEntries()...)
	c.snap.Party = PartyRoster{Members: []PartyMember{{ID: "a", Name: "Ann", Enabled: true}, {ID: "b", Name: "Bo", Enabled: true}}}
	c.add("user", "the gate")
	c.src.snap = c.snap
	for round, windows := 0, []Window{
		{Profile: ProfileScene, ScopeID: "main"},
		{Profile: ProfilePartyShort, ScopeID: "party:a"},
		{Profile: ProfilePartyShort, ScopeID: "party:b"},
		{Profile: ProfileUniverseShort, ScopeID: "main"},
	}; round < 2; round++ {
		for _, win := range windows {
			win.ChatID = "once"
			p, err := c.eng.Pull(context.Background(), c.src, PullRequest{Window: win, Connection: testConn(32768)})
			if err != nil {
				t.Fatal(err)
			}
			for _, text := range []string{"ALWAYS-1", "KEYED-1", "FORCED-1", "TAIL-1"} {
				if n := timesInPrompt(p, text); n != 1 {
					t.Errorf("round %d, %s %s: %q %d times", round, win.Profile, win.ScopeID, text, n)
				}
			}
		}
	}
}

// Two entries are two entries, even with the same text.
func TestSeparateEntriesWithSameTextBothSent(t *testing.T) {
	c := newOnceChat(t, keyedLore("1", "One", 1000, "SAME"), keyedLore("2", "Two", 1000, "SAME"))
	c.turn("quiet", "hello", true, 0, map[string]int{"SAME": 0})
	c.turn("trigger", "the gate", false, 0, map[string]int{"SAME": 2})
	c.turn("again", strings.Repeat("the gate ", 3), false, 0, map[string]int{"SAME": 2})
}

// Editing lore that was sent never changes what the provider already has, and
// the newest copy is last and says that it counts.
func TestLoreEditsKeepSentPromptUnchanged(t *testing.T) {
	c := newOnceChat(t, onceEntries()[:1]...)
	sent := func(text string) (string, bool) {
		c.src.snap = c.snap
		c.src.snap.ChatLore = append([]lore.Entry(nil), c.snap.ChatLore...)
		c.req.Window.Main = Main{Kind: MainText, Text: text}
		p, err := c.eng.Pull(context.Background(), c.src, c.req)
		if err != nil {
			t.Fatal(err)
		}
		c.add("user", text)
		c.add("assistant", "reply to "+text)
		var b strings.Builder
		for _, block := range p.Blocks {
			if block.Text != text {
				b.WriteString(block.Text + "\n")
			}
		}
		return b.String(), p.Rebuilt
	}
	before, _ := sent("start")
	for i, text := range []string{"ALWAYS-2", "ALWAYS-3", "", "ALWAYS-1", "ALWAYS-4"} {
		if text != "" {
			c.snap.ChatLore[0].Description = text
		}
		now, rebuilt := sent(fmt.Sprintf("message %d", i))
		if rebuilt || !strings.HasPrefix(now, before) {
			t.Fatalf("edit %d (%q): rebuilt=%v, sent text changed:\n%s\n---\n%s", i, text, rebuilt, before, now)
		}
		before = now
	}
	newest := "(Updated 4, replaces all earlier versions) ALWAYS-4"
	if at := strings.LastIndex(before, "(Updated"); at < 0 || !strings.HasPrefix(before[at:], newest) {
		t.Fatalf("the last copy is not %q:\n%s", newest, before)
	}
}
