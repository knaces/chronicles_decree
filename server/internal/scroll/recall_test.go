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

// recallChat is a chat whose early turns do not fit a window of 6000.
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
	conn := testConn(6000)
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
	if !strings.Contains(text, "[Turn 3, Vale]\n") || !strings.Contains(text, recallFact) {
		t.Fatalf("recalled = %q", text)
	}
	if on.PrefixHash != off.PrefixHash || on.PromptCacheKey != off.PromptCacheKey {
		t.Fatal("recall changed the cached prefix")
	}
	if on.TotalTokens > on.MaxWindow || on.Budget.Hard.Lore != off.Budget.Hard.Lore+on.TotalTokens-off.TotalTokens {
		t.Fatalf("budget: total %d of %d, lore %d", on.TotalTokens, on.MaxWindow, on.Budget.Hard.Lore)
	}
	// The recalled text follows every turn, so the cached history stays put.
	seen := false
	for _, b := range on.Blocks {
		seen = seen || b.Source == SourceChatRecall
		if seen && b.Source == SourceChatTurn {
			t.Fatal("a turn follows the recalled text")
		}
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
	// Room taken by recall is not counted as growth of the chat.
	with, without := newEngineForTest(nil, nil), newEngineForTest(nil, nil)
	for i := range 12 {
		grown, plain := recallChat(4000), recallChat(0)
		for j := range i {
			row := Row{ID: fmt.Sprint("n", j), Position: 200 + j, Role: "assistant", Text: strings.Repeat("Quiet hours pass. ", 10)}
			grown.Rows, plain.Rows = append(grown.Rows, row), append(plain.Rows, row)
			grown.LastCommittedRowID, plain.LastCommittedRowID = row.ID, row.ID
		}
		a, b := recallPull(t, with, grown, recallAsk), recallPull(t, without, plain, recallAsk)
		if a.Rebuilt != b.Rebuilt || a.PrefixHash != b.PrefixHash || a.TotalTokens > a.MaxWindow {
			t.Fatalf("pull %d: rebuilt %v, without recall %v, %d tokens", i, a.Rebuilt, b.Rebuilt, a.TotalTokens)
		}
	}
}

func TestSearchTerms(t *testing.T) {
	got := lore.SearchTerms("Mira's swords weren't in the glass; 銀の鍵")
	want := []string{"mira", "sword", "glass", "銀の", "の鍵"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("terms = %q, want %q", got, want)
	}
}
