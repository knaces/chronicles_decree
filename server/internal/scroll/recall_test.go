package scroll

import (
	"context"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

const recallFact = "The merchant swears the silver key opens the crypt beneath the chapel."

// recallChat is a chat whose early turns do not fit a window of 12000.
func recallChat(tokens int) Snapshot {
	snap := Snapshot{
		Card:     &Card{ID: "c", Name: "Vale"},
		Settings: ChatSettings{UserDisplayName: "Kai", UniverseDisplayName: "Vale"},
		Scroll:   ScrollSettings{RecallTokens: tokens},
	}
	for i := range 60 {
		reply := fmt.Sprintf("Mira walks along the road with you and the merchant. Marker%d. %s", i, strings.Repeat("The rain keeps falling. ", 8))
		if i == 3 {
			reply += "\n\n" + recallFact
		}
		snap.Rows = append(snap.Rows,
			Row{ID: fmt.Sprint("u", i), Position: 2*i + 1, Role: "user", Text: "I walk on with Mira."},
			Row{ID: fmt.Sprint("a", i), Position: 2*i + 2, Role: "assistant", Text: reply})
	}
	snap.LastCommittedRowID = "a59"
	return snap
}

func recallPull(t *testing.T, engine *ScrollEngine, snap Snapshot, text string) Payload {
	t.Helper()
	conn := testConn(12000)
	conn.Scroll.Budget = ScrollBudgetConfig{Preset: "traditional"}
	payload, err := engine.Pull(context.Background(), &memSource{snap: snap}, PullRequest{
		Window: Window{ChatID: "chat", Main: Main{Kind: MainText, Text: text}}, Connection: conn,
	})
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

func recalledText(p Payload) string {
	text := ""
	for _, b := range blocksBySource(p.Blocks, SourceChatRecall) {
		text += b.Text
	}
	return text
}

const recallAsk = "I look at the silver key and wonder about the crypt."

func TestRecallQuotesTurnsThatLeftThePrompt(t *testing.T) {
	off := recallPull(t, newEngineForTest(nil, nil), recallChat(0), recallAsk)
	if recalledText(off) != "" || hasBlockText(off.Blocks, recallFact) {
		t.Fatal("recall is off, or the fact is still in the prompt")
	}
	engine := newEngineForTest(nil, nil)
	on := recallPull(t, engine, recallChat(1000), recallAsk)
	text := recalledText(on)
	if !strings.Contains(text, "[Turn 3, 57 turns ago, Vale]\n") || !strings.Contains(text, recallFact) {
		t.Fatalf("recalled = %q", text)
	}
	if on.PrefixHash != off.PrefixHash || on.PromptCacheKey != off.PromptCacheKey {
		t.Fatal("recall changed the cached prefix")
	}
	if on.TotalTokens > on.MaxWindow || on.Budget.Hard.Lore != off.Budget.Hard.Lore+on.TotalTokens-off.TotalTokens {
		t.Fatalf("budget: total %d of %d, lore %d", on.TotalTokens, on.MaxWindow, on.Budget.Hard.Lore)
	}
	again := recallPull(t, engine, recallChat(1000), recallAsk)
	if again.Rebuilt || !reflect.DeepEqual(again.Blocks, on.Blocks) {
		t.Fatal("the same message gave another prompt")
	}
	// A deleted row is gone from recall too.
	snap := recallChat(1000)
	snap.Rows = append(snap.Rows[:7:7], snap.Rows[8:]...)
	if got := recalledText(recallPull(t, newEngineForTest(nil, nil), snap, recallAsk)); strings.Contains(got, "crypt") {
		t.Fatalf("recalled a deleted row: %q", got)
	}
}

func TestRecallStaysOutOfTheWay(t *testing.T) {
	engine := newEngineForTest(nil, nil)
	for _, text := range []string{"I walk on with Mira.", "I nod.", "Marker59"} {
		if got := recalledText(recallPull(t, engine, recallChat(1000), text)); got != "" {
			t.Fatalf("%q recalled %q", text, got)
		}
	}
	if got := recalledText(recallPull(t, engine, recallChat(100), recallAsk)); got != "" {
		t.Fatalf("recalled past the cap: %q", got)
	}
}

func sentTexts(p Payload) []string {
	var out []string
	for _, b := range append(append([]Block(nil), p.Blocks...), p.Main...) {
		out = append(out, b.Text)
	}
	return out
}

// A quote is part of the sent prompt: later turns append behind it, and a
// rebuild lets it go.
func TestRecallStaysPlacedUntilRebuild(t *testing.T) {
	engine := newEngineForTest(nil, nil)
	snap := recallChat(1000)
	first := sentTexts(recallPull(t, engine, snap, recallAsk))
	snap.Rows = append(snap.Rows,
		Row{ID: "u60", Position: 121, Role: "user", Text: recallAsk},
		Row{ID: "a60", Position: 122, Role: "assistant", Text: "Mira shrugs."})
	snap.LastCommittedRowID = "a60"
	next := recallPull(t, engine, snap, "I nod.")
	if next.Rebuilt || strings.Count(recalledText(next), recallFact) != 1 {
		t.Fatalf("rebuilt %v, recalled %q", next.Rebuilt, recalledText(next))
	}
	if got := sentTexts(next); !reflect.DeepEqual(got[:len(first)], first) {
		t.Fatalf("the sent prompt changed:\n%q\n%q", got[len(first)-3:len(first)], first[len(first)-3:])
	}
	if len(next.LoreActivation.Appends) != 1 || next.LoreActivation.Appends[0] != "Recalled turn 3" {
		t.Fatalf("appends = %q", next.LoreActivation.Appends)
	}
	// What is quoted already is not quoted again.
	if got := recallPull(t, engine, snap, "And the crypt below the chapel?"); strings.Count(recalledText(got), recallFact) != 1 {
		t.Fatalf("recalled = %q", recalledText(got))
	}
	for _, entry := range engine.entries {
		entry.dirty = true
	}
	if got := recallPull(t, engine, snap, "I nod."); !got.Rebuilt || recalledText(got) != "" {
		t.Fatalf("after a rebuild: %q", recalledText(got))
	}
}

func TestRecallFollowsAnEditedMessage(t *testing.T) {
	engine := newEngineForTest(nil, nil)
	recallPull(t, engine, recallChat(1000), recallAsk)
	if got := recalledText(recallPull(t, engine, recallChat(1000), "I nod.")); got != "" {
		t.Fatalf("kept the quote of the replaced message: %q", got)
	}
}

// The answered message can be the first one after the scroll section; its quote
// then sits at the top, away from the row it is recognized by.
func TestRecallDropsAQuoteAtTheTopOfTheTail(t *testing.T) {
	snap := recallChat(1000)
	plan := ResolvedMain{History: snap.Rows, Blocks: []Block{{Role: "user", Text: recallAsk}}}
	e := &entryState{maxWindow: 12000, volatileStartIndex: len(snap.Rows)}
	payload := Payload{Blocks: []Block{{Source: SourceChatTurn, TurnID: "u50"}}}
	if !e.addRecall(recallRequest(e, snap, ProfileScene, plan), payload, plan, RenderRules{}, nil) {
		t.Fatal("nothing recalled")
	}
	plan.Blocks = []Block{{Role: "user", Text: "I nod."}}
	e.dropOtherRecall(recallRequest(e, snap, ProfileScene, plan))
	if len(e.loreAppends) != 0 {
		t.Fatalf("kept %q", e.loreAppends[0].Text)
	}
}

// Paid compression only gets rows a coming prompt can use.
func TestCompressibleRows(t *testing.T) {
	engine := newEngineForTest(nil, nil)
	pull := func(mcw int, preset string) map[string]bool {
		conn := testConn(mcw)
		conn.Scroll.Budget = ScrollBudgetConfig{Preset: preset}
		chatID := fmt.Sprint(mcw, preset)
		if _, err := engine.Pull(context.Background(), &memSource{snap: recallChat(0)}, PullRequest{
			Window: Window{ChatID: chatID, Main: Main{Kind: MainText, Text: "I nod."}}, Connection: conn,
		}); err != nil {
			t.Fatal(err)
		}
		return engine.CompressibleRows(chatID)
	}
	if got := pull(12000, "balanced"); len(got) == 0 || got["a0"] || got["a59"] {
		t.Fatalf("rows = %v, want some between the oldest and the newest", got)
	}
	if got := pull(100000, "balanced"); len(got) != 0 {
		t.Fatalf("the whole chat fits, but rows = %v", got)
	}
	if got := pull(12000, "traditional"); len(got) != 0 {
		t.Fatalf("no compression bucket, but rows = %v", got)
	}
	if got := engine.CompressibleRows("unopened"); len(got) != 0 {
		t.Fatalf("a chat without a prompt has rows %v", got)
	}
}

func TestSearchTerms(t *testing.T) {
	got := lore.SearchTerms("Mira's swords weren't in the glass; 銀の鍵")
	want := []string{"mira", "sword", "glass", "銀の", "の鍵"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("terms = %q, want %q", got, want)
	}
}
