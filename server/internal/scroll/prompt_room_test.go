package scroll

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func pullOnce(t *testing.T, eng *ScrollEngine, snap Snapshot, conn ConnectionSnapshot, main Main, profile ProfileKind) (Payload, error) {
	t.Helper()
	return eng.Pull(context.Background(), &memSource{snap: snap}, PullRequest{
		Window: Window{ChatID: "c", Profile: profile, ScopeID: "main", Main: main}, Connection: conn})
}

func placedLore(p Payload) string {
	a := p.LoreActivation
	return strings.Join(append(append(append([]string{}, a.Baked...), a.Appends...), a.Transient...), ",")
}

// An entry added before another renumbers it; its cooldown stays.
func TestCooldownSurvivesNewNeighbor(t *testing.T) {
	eng := newEngineForTest(newTestClock(), nil)
	rumor := alwaysOnLore("1", "Rumor", "A rumor.")
	rumor.Ref, rumor.Transient, rumor.Cooldown = "chat:rumor", true, 3
	snap := Snapshot{ChatLore: []lore.Entry{rumor}, Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}}}
	p, _ := pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "one"}, ProfileScene)
	if placedLore(p) != "Rumor" {
		t.Fatal(placedLore(p))
	}
	snap.Rows = append(snap.Rows, Row{ID: "u", Position: 2, Role: "user", Text: "one"}, Row{ID: "a", Position: 3, Role: "assistant", Text: "ok"})
	p, _ = pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "two"}, ProfileScene)
	if placedLore(p) != "" {
		t.Fatal("control: cooldown does not hold")
	}
	other := keyedLore("1", "Other", 1000, "x")
	other.Ref = "chat:other"
	rumor.ID = "2"
	snap.ChatLore = []lore.Entry{other, rumor}
	p, _ = pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "two"}, ProfileScene)
	if got := placedLore(p); got != "" {
		t.Errorf("placed %q inside its cooldown after another entry was added before it", got)
	}
}

// Starring an entry the build passed over does not send it.
func TestStarDoesNotSendPassedOver(t *testing.T) {
	run := func(note int) string {
		eng := newEngineForTest(newTestClock(), nil)
		big, over := alwaysOnLore("1", "Big", strings.Repeat("a", 700)), alwaysOnLore("2", "Over", strings.Repeat("b", 150))
		tail := keyedLore("3", "Tail", 1000, strings.Repeat("t", 400))
		tail.Transient, tail.MatchTurns, tail.MatchTokenWindow = true, 1, 0
		big.Ref, over.Ref, tail.Ref = "chat:1", "chat:2", "chat:3"
		snap := Snapshot{ChatLore: []lore.Entry{big, over, tail}, Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}}}
		p, _ := pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "the gate"}, ProfileScene)
		if strings.Join(p.LoreActivation.Dropped, ",") != "Over" {
			t.Fatal(p.LoreActivation)
		}
		snap.ChatLore = []lore.Entry{big, over, tail}
		snap.ChatLore[1].Note = note
		for range 2 {
			p, _ = pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "walk on"}, ProfileScene)
			t.Log(note, p.Rebuilt, p.LoreActivation)
		}
		return placedLore(p)
	}
	if plain, starred := run(0), run(1); plain != starred {
		t.Errorf("without a star %q is sent, with a star %q", plain, starred)
	}
}

// Lore over 64000 tokens is trimmed to exactly the room there is.
func TestLargeLoreTrimFits(t *testing.T) {
	var entries []lore.Entry
	for i := 0; i < 400; i++ {
		entries = append(entries, alwaysOnLore(fmt.Sprint(i+1), fmt.Sprintf("E%d", i), strings.Repeat("x", 480)))
	}
	snap := Snapshot{ChatLore: entries, Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}},
		Card:   &Card{Name: "C", Instructions: []Instruction{{ID: "i", Name: "i", DefaultToggle: true, Text: strings.Repeat("y", 60000)}}},
		Scroll: ScrollSettings{Lore: LoreSettings{Configured: true}}}
	bad := 0
	for mcw := 180000; mcw < 200000; mcw += 777 {
		_, err := pullOnce(t, newEngineForTest(newTestClock(), nil), snap, testConn(mcw), Main{Kind: MainText, Text: "hello"}, ProfileScene)
		if err != nil {
			bad++
			if bad == 1 {
				t.Errorf("context %d: %v", mcw, err)
			}
		}
	}
	t.Logf("%d sizes failed", bad)
}

// Instructions that grow with macros take the room from regular lore.
func TestLoreGivesWayToMacroGrowth(t *testing.T) {
	card := &Card{Name: "C", Instructions: []Instruction{{ID: "i", Name: "i", DefaultToggle: true, Text: strings.Repeat("{{user}} walks. ", 60)}}}
	snap := Snapshot{Card: card, Settings: ChatSettings{UserDisplayName: "Maximiliana von Hohenstein"},
		Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}}}
	for i := 0; i < 60; i++ {
		snap.ChatLore = append(snap.ChatLore, alwaysOnLore(fmt.Sprint(i+1), fmt.Sprintf("E%d", i), strings.Repeat("x", 90)))
	}
	snap.Scroll.Lore = LoreSettings{Configured: true, Percent: 80, TransientPercent: 40, AppendPercent: 15}
	p, err := pullOnce(t, newEngineForTest(newTestClock(), nil), snap, testConn(4096), Main{Kind: MainText, Text: "hello"}, ProfileScene)
	if err != nil {
		t.Errorf("regular lore could give way, but the send is refused: %v", err)
	} else {
		t.Log(p.TotalTokens)
	}
}

func TestMacroGrowthLeavesNoHole(t *testing.T) {
	card := &Card{Name: "C", Instructions: []Instruction{{ID: "i", Name: "i", DefaultToggle: true, Text: strings.Repeat("{{user}} walks. ", 60)}}}
	snap := Snapshot{Card: card, Settings: ChatSettings{UserDisplayName: "Maximiliana von Hohenstein"}}
	for i := 0; i < 80; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		snap.Rows = append(snap.Rows, Row{ID: fmt.Sprint(i), Position: i + 1, Role: role, Text: strings.Repeat("z", 100)})
	}
	p, err := pullOnce(t, newEngineForTest(newTestClock(), nil), snap, testConn(4096), Main{Kind: MainText, Text: "hello"}, ProfileScene)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, b := range blocksBySource(p.Blocks, SourceChatTurn) {
		ids = append(ids, b.TurnID)
	}
	if p.trimmed > 0 {
		t.Errorf("default settings, rebuild: %d recent turns dropped out of the middle; turns sent %v, warnings %v", p.trimmed, ids, p.Warnings)
	}
}

// A pull that starts as an append and ends in a rebuild rolls once.
func TestProbabilityRollsOncePerPull(t *testing.T) {
	rolls := 0
	eng := newEngineForTest(newTestClock(), func() float64 { rolls++; return []float64{0.9, 0.1, 0.9, 0.9}[min(rolls-1, 3)] })
	e := alwaysOnLore("1", "Chance", "CHANCE")
	e.TurnCount, e.ProbabilitySet, e.Probability = 0, true, 50
	sw := alwaysOnLore("2", "Sent", "SENT")
	snap := Snapshot{ChatLore: []lore.Entry{e, sw}, Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}}}
	conn := testConn(8192)
	conn.Scroll.Budget = ScrollBudgetConfig{Mode: "advanced", RebuildTurns: 1000}
	if _, err := pullOnce(t, eng, snap, conn, Main{Kind: MainText, Text: "one"}, ProfileScene); err != nil {
		t.Fatal(err)
	}
	rolls = 1
	snap.ChatLore = []lore.Entry{e, sw}
	forced := alwaysOnLore("3", "Forced", strings.Repeat("f", 5600))
	forced.IgnoreBudget = true
	snap.ChatLore = append(snap.ChatLore, forced)
	for i := 0; i < 8; i++ {
		snap.Rows = append(snap.Rows, Row{ID: fmt.Sprint(i), Position: 2 + i, Role: "user", Text: strings.Repeat("q", 400)})
	}
	conn.ContextSize += 300
	p, err := pullOnce(t, eng, snap, conn, Main{Kind: MainText, Text: "two"}, ProfileScene)
	if err != nil {
		t.Fatal(err)
	}
	t.Log(p.Rebuilt, p.Build.Reason, p.TotalTokens, rolls)
	if rolls != 2 {
		t.Errorf("one pull (rebuilt=%v) rolled %d times; the entry that won the first roll: %q", p.Rebuilt, rolls-1, placedLore(p))
	}
}

// Transient lore is measured with its {{= }} filled in.
func TestFilledLoreIsMeasured(t *testing.T) {
	e := alwaysOnLore("1", "Bag", "The bag holds {{= bag }}")
	e.Transient = true
	snap := Snapshot{ChatLore: []lore.Entry{e}, Extensions: &ExtensionSnapshot{Values: func(string) (map[string]any, error) {
		return map[string]any{"bag": strings.Repeat("rope and candles, ", 60)}, nil
	}}}
	for i := 0; i < 80; i++ {
		role := "user"
		if i%2 == 1 {
			role = "assistant"
		}
		snap.Rows = append(snap.Rows, Row{ID: fmt.Sprint(i), Position: i + 1, Role: role, Text: strings.Repeat("z", 100)})
	}
	p, err := pullOnce(t, newEngineForTest(newTestClock(), nil), snap, testConn(4096), Main{Kind: MainText, Text: "hello"}, ProfileScene)
	if err != nil {
		t.Fatal(err)
	}
	if p.trimmed > 0 || tokensOfBlocks(blocksBySource(p.Blocks, SourceLorebookTransient)) > p.LoreActivation.Budget {
		t.Errorf("%d recent turns dropped; transient lore takes %d tokens with a lore cap of %d, reported dropped %v", p.trimmed,
			tokensOfBlocks(blocksBySource(p.Blocks, SourceLorebookTransient)), p.LoreActivation.Budget, p.LoreActivation.Dropped)
	}
}

// Transient lore of the turn before takes no append room of this turn.
func TestFadedTransientFreesAppendRoom(t *testing.T) {
	run := func(first string) string {
		eng := newEngineForTest(newTestClock(), nil)
		big := alwaysOnLore("1", "Big", strings.Repeat("a", 700))
		tail := keyedLore("2", "Tail", 1000, strings.Repeat("t", 400))
		tail.Transient, tail.MatchTurns, tail.MatchTokenWindow = true, 1, 0
		ford := keyedLore("3", "Ford", 1000, strings.Repeat("f", 120))
		ford.Keywords, ford.MatchTurns, ford.MatchTokenWindow = []string{"ford"}, 1, 0
		snap := Snapshot{ChatLore: []lore.Entry{big, tail, ford}, Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}}}
		if _, err := pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: first}, ProfileScene); err != nil {
			t.Fatal(err)
		}
		snap.Rows = append(snap.Rows, Row{ID: "u", Position: 2, Role: "user", Text: first}, Row{ID: "a", Position: 3, Role: "assistant", Text: "ok"})
		p, _ := pullOnce(t, eng, snap, testConn(8192), Main{Kind: MainText, Text: "to the ford"}, ProfileScene)
		return placedLore(p)
	}
	if with, without := run("the gate"), run("hello"); with != without {
		t.Errorf("after a turn with transient lore %q is sent, without it %q; nothing transient is in either prompt", with, without)
	}
}

// A card saved while a send already has its snapshot reaches the next send.
func TestEditDuringSendReachesNextSend(t *testing.T) {
	ctx := context.Background()
	eng := newEngineForTest(newTestClock(), nil)
	card := func(text string) Snapshot {
		return Snapshot{Card: &Card{Name: "C", Instructions: []Instruction{{ID: "i", Name: "i", DefaultToggle: true, Text: text}}},
			Rows: []Row{{ID: "g", Position: 1, Role: "assistant", Text: "hi"}}}
	}
	old, edited := card("OLD-RULES"), card("NEW-RULES")
	main := Main{Kind: MainText, Text: "hello"}
	if _, err := pullOnce(t, eng, old, testConn(8192), main, ProfileScene); err != nil {
		t.Fatal(err)
	}
	// A send has read `old`; the card is saved and announced; then the send pulls.
	eng.ApplyChange(ctx, Change{Kind: ChangeCard})
	if _, err := pullOnce(t, eng, old, testConn(8192), main, ProfileScene); err != nil {
		t.Fatal(err)
	}
	p, err := pullOnce(t, eng, edited, testConn(8192), main, ProfileScene)
	if err != nil {
		t.Fatal(err)
	}
	if timesInPrompt(p, "NEW-RULES") != 1 {
		t.Errorf("the send after the edit still carries the old instructions (rebuilt=%v)", p.Rebuilt)
	}
}
