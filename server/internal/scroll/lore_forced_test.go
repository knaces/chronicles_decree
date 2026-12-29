package scroll

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

type forcedChat struct {
	t    *testing.T
	eng  *ScrollEngine
	src  *memSource
	snap Snapshot
	req  PullRequest
}

func newForcedChat(t *testing.T, mcw int, rows []Row, entries ...lore.Entry) *forcedChat {
	c := &forcedChat{
		t: t, eng: newEngineForTest(newTestClock(), func() float64 { return 0.5 }),
		snap: Snapshot{Rows: rows, ChatLore: entries},
		req:  PullRequest{Window: Window{ChatID: "forced", Profile: ProfileScene, ScopeID: "main"}, Connection: testConn(mcw)},
	}
	c.src = &memSource{}
	return c
}

// send pulls the prompt for a new user message, then commits it with a reply.
func (c *forcedChat) send(text string) Payload {
	c.t.Helper()
	c.src.snap = c.snap
	c.req.Window.Main = Main{Kind: MainText, Text: text}
	p, err := c.eng.Pull(context.Background(), c.src, c.req)
	if err != nil {
		c.t.Fatalf("%q: %v", text, err)
	}
	if p.TotalTokens > c.req.Connection.ContextSize {
		c.t.Fatalf("%q: %d tokens in a %d context", text, p.TotalTokens, c.req.Connection.ContextSize)
	}
	n := len(c.snap.Rows)
	c.snap.Rows = append(c.snap.Rows,
		Row{ID: fmt.Sprintf("u%d", n), Position: n + 1, Role: "user", Text: text},
		Row{ID: fmt.Sprintf("a%d", n), Position: n + 2, Role: "assistant", Text: "ok"})
	return p
}

func forcedLore(id, name, text string) lore.Entry {
	e := keyedLore(id, name, 1000, text)
	e.IgnoreBudget = true
	return e
}

func timesInPrompt(p Payload, text string) int {
	n := 0
	for _, b := range p.Blocks {
		n += strings.Count(b.Text, text)
	}
	return n
}

// ignore_budget lore that triggers mid-chat joins although the append cap is
// used up, and takes none of the room regular lore has there.
func TestForcedLoreIgnoresAppendCap(t *testing.T) {
	forced := forcedLore("1", "Forced", strings.Repeat("f", 900))
	forced.TurnCount, forced.Keywords = 0, []string{"dragon"}
	first := keyedLore("2", "First", 10, strings.Repeat("a", 120))
	second := keyedLore("3", "Second", 20, strings.Repeat("b", 120))
	small := keyedLore("4", "Small", 30, "s")
	small.TurnCount, small.Keywords = 0, []string{"dragon"}
	// Append cap 184: First fills most of it, Second has to wait.
	c := newForcedChat(t, 8192, nil, forced, first, second, small)
	c.send("hello")
	p := c.send("the gate opens")
	if act := p.LoreActivation; strings.Join(act.Appends, ",") != "First" || strings.Join(act.Deferred, ",") != "Second" {
		t.Fatalf("appends=%v deferred=%v, want First in and Second waiting", act.Appends, act.Deferred)
	}
	p = c.send("a dragon lands")
	if got := strings.Join(p.LoreActivation.Appends, ","); p.Rebuilt || got != "First,Small,Forced" {
		t.Fatalf("rebuilt=%v appends=%q, want First,Small,Forced", p.Rebuilt, got)
	}
}

// When the free room itself is too small, the message that triggers the entry
// is sent after one rebuild with the entry in it; later messages append again.
func TestForcedLoreRebuildsOnceWhenRoomIsShort(t *testing.T) {
	for _, transient := range []bool{false, true} {
		text := strings.Repeat("f", 1500)
		forced := forcedLore("1", "Forced", text)
		forced.Transient = transient
		var rows []Row
		for i := 0; i < 60; i++ {
			role := "user"
			if i%2 == 1 {
				role = "assistant"
			}
			rows = append(rows, Row{ID: fmt.Sprintf("r%d", i), Position: i + 1, Role: role, Text: strings.Repeat("h", 100)})
		}
		c := newForcedChat(t, 4000, rows, forced)
		c.send("hello")
		if p := c.send("still quiet"); p.Rebuilt || timesInPrompt(p, text) != 0 {
			t.Fatalf("transient=%v: rebuilt=%v before the trigger", transient, p.Rebuilt)
		}
		p := c.send("the gate opens")
		if !p.Rebuilt || timesInPrompt(p, text) != 1 {
			t.Fatalf("transient=%v: rebuilt=%v, entry sent %d times, want one rebuild with it", transient, p.Rebuilt, timesInPrompt(p, text))
		}
		for i := 0; i < 3; i++ {
			p := c.send("the gate again")
			if p.Rebuilt || timesInPrompt(p, text) != 1 {
				t.Fatalf("transient=%v, turn %d: rebuilt=%v, entry sent %d times", transient, i, p.Rebuilt, timesInPrompt(p, text))
			}
		}
	}
}
