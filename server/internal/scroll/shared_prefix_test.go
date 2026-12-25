package scroll

import (
	"context"
	"strings"
	"testing"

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

func TestLongerReplyKeepsTheSentPrefix(t *testing.T) {
	c := newStabilityChat(t, 65536, 4, keywordLore("1", "gate", "Gate lore."))
	c.conn.AutoReserveLimit = 16384
	first := c.send("open the gate")
	if first.MaxWindow != 65536-4096 {
		t.Fatalf("new chat limit = %d", first.MaxWindow)
	}
	c.commit("open the gate", "it opens")
	c.src.snap.LargestReply = 5000

	party := c.pullAs(ProfilePartyPiggyback, "party:1", c.answerLast())
	if !party.Cached || party.PrefixHash != first.PrefixHash {
		t.Fatal("a longer reply cost a party member the scene's prefix")
	}
	next := c.send("walk on")
	if !next.Cached || !strings.HasPrefix(reusable(next), reusable(first)) {
		t.Fatal("a longer reply rebuilt the prompt")
	}

	// The next rebuild packs for the longer replies.
	c.eng.ForgetChat("chat1")
	if p := c.send("walk on"); p.MaxWindow != 65536-12288 || p.Budget.ReplyRoom != 12288 {
		t.Fatalf("rebuilt limit = %d, reply room = %d", p.MaxWindow, p.Budget.ReplyRoom)
	}
}
