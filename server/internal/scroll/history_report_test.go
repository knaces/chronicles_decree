package scroll

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// The report sorts every turn by the form it was really sent in, and counts a
// turn once.
func TestHistoryReport(t *testing.T) {
	rows := []Row{
		{ID: "g", Turn: 0, Role: "assistant", Origin: "greeting"},
		{ID: "u1", Turn: 1, Role: "user"}, {ID: "a1", Turn: 1, Role: "assistant"},
		{ID: "u2", Turn: 2, Role: "user"}, {ID: "a2", Turn: 2, Role: "assistant"},
		{ID: "u3", Turn: 3, Role: "user"}, {ID: "a3", Turn: 3, Role: "assistant"},
		{ID: "u4", Turn: 4, Role: "user"}, {ID: "a4", Turn: 4, Role: "assistant"},
		{ID: "u5", Turn: 5, Role: "user"},
	}
	head := []headRow{
		{"a2", formCompressed, 10, false}, {"u2", formVerbatim, 10, false},
		{"a1", formCOT, 20, true}, {"u1", formVerbatim, 10, false}, {"g", formVerbatim, 0, false},
	}
	blocks := []Block{
		{Source: SourceSummaryHead, Tokens: 53},
		{Source: SourceChatTurn, TurnID: "u3", Tokens: 5},
		{Source: SourceChatTurn, TurnID: "a3", Tokens: 7, Compressed: true},
		{Source: SourceChatTurn, TurnID: "u4", Tokens: 5},
		{Source: SourceChatTurn, TurnID: "a4", Tokens: 9},
		{Source: SourceTransientTurn, TurnID: "u5", Tokens: 3},
	}
	got := *historyReport(blocks, head, rows)
	want := HistoryReport{
		COT:        HistoryPart{Turns: 1, Tokens: 22},
		Compressed: HistoryPart{Turns: 2, Tokens: 10 + 7},
		Verbatim:   HistoryPart{Turns: 3, Tokens: 21 + 5 + 5 + 9 + 3},
		WithoutCOT: 1, FirstTurn: 0, LastTurn: 5,
	}
	if got != want {
		t.Fatalf("report = %+v, want %+v", got, want)
	}
	// A COT that was passed over for saving too little is not a missing one.
	head[0] = headRow{"a2", formVerbatim, 10, true}
	if got := historyReport(blocks, head, rows); got.WithoutCOT != 0 || got.Verbatim.Turns != 4 {
		t.Fatalf("passed over report = %+v", got)
	}
	// Turns the window trim dropped are not in the final blocks.
	if got := historyReport(blocks[4:], head, rows); got.FirstTurn != 4 || got.Verbatim.Turns != 2 || got.COT.Turns != 0 {
		t.Fatalf("trimmed report = %+v", got)
	}
}

// A COT is used from a quarter saved on, whoever wrote the message; a message
// whose COT is too long goes as it would without one. Compressed text has no limit.
func TestCOTMustSave(t *testing.T) {
	full, limit := strings.Repeat("x", 100), strings.Repeat("s", 75)
	over := limit + "s"
	for _, c := range []struct {
		summary, compressed string
		allow               bool
		want                historyForm
	}{
		{limit, "", true, formCOT},
		{limit, "tiny", true, formCOT},
		{over, "", true, formVerbatim},
		{over, over, true, formCompressed},
		{over, over, false, formVerbatim},
	} {
		row := Row{ID: "p", Role: "assistant", Origin: "party", Member: "m", Text: full, Summary: c.summary, CompressedText: c.compressed}
		if _, got := summaryRowText(row, nil, c.allow); got != c.want {
			t.Errorf("form of %d/%d = %v, want %v", len(c.summary), len(c.compressed), got, c.want)
		}
	}
}

// COT is asked for only by a prompt that uses it, for each kind of reply.
func TestCOTInstructionFollowsTheSplit(t *testing.T) {
	yes, no := true, false
	shares := func(r, v, c float64) BudgetShares { return BudgetShares{Reserved: &r, Verbatim: &v, Compression: &c} }
	snap := Snapshot{
		COTInstruction: "ASK scene", FinalInstruction: "LAST",
		PartyPrompts:    PartyPrompts{COT: "ASK party", Post: "POST"},
		UniversePrompts: UniversePrompts{COT: "ASK universe"},
	}
	for i, c := range []struct {
		budget ScrollBudgetConfig
		want   bool
	}{
		{ScrollBudgetConfig{}, true},
		{ScrollBudgetConfig{Preset: "traditional"}, false},
		{ScrollBudgetConfig{Mode: "simple", COT: &no}, true},
		{ScrollBudgetConfig{Mode: "advanced"}, true},
		{ScrollBudgetConfig{Mode: "advanced", COT: &no}, false},
		{ScrollBudgetConfig{Mode: "advanced", Preset: "traditional"}, false},
		{ScrollBudgetConfig{Mode: "advanced", Preset: "traditional", COT: &yes}, true},
		{ScrollBudgetConfig{Mode: "advanced", COT: &yes, Shares: shares(20, 50, 30)}, false},
	} {
		for _, profile := range []ProfileKind{ProfileScene, ProfilePartyPiggyback, ProfilePartyShort, ProfileUniverseParty, ProfileUniverseShort} {
			conn := testConn(8000)
			conn.Scroll.Budget = c.budget
			p, err := newEngineForTest(nil, nil).Pull(context.Background(), &memSource{snap: snap}, PullRequest{
				Window: Window{ChatID: "c", Profile: profile, Surface: SurfaceForProfile(profile), Main: Main{Kind: MainText, Text: "Hi"}}, Connection: conn,
			})
			if err != nil {
				t.Fatal(err)
			}
			if got := len(blocksBySource(p.Blocks, SourceCOTInstruction)); (got == 1) != c.want {
				t.Errorf("case %d, %s: %d COT instructions, want %v", i, profile, got, c.want)
			}
		}
	}
}

// Only the narrator is told whose lines are not theirs, and after the history.
func TestNarratorLeavesMembersLines(t *testing.T) {
	snap := Snapshot{COTInstruction: "ASK", PartyPrompts: PartyPrompts{Narrator: "LEAVE Mira"}}
	for _, profile := range []ProfileKind{ProfileScene, ProfilePartyPiggyback, ProfilePartyShort, ProfileUniverseParty, ProfileUniverseShort} {
		p, err := newEngineForTest(nil, nil).Pull(context.Background(), &memSource{snap: snap}, PullRequest{
			Window: Window{ChatID: "c", Profile: profile, Surface: SurfaceForProfile(profile), Main: Main{Kind: MainText, Text: "Hi"}}, Connection: testConn(8000),
		})
		if err != nil {
			t.Fatal(err)
		}
		at := slices.IndexFunc(p.Blocks, func(b Block) bool { return b.Text == "LEAVE Mira" })
		if (at >= 0) != (profile == ProfileScene) {
			t.Errorf("%s: block at %d", profile, at)
		}
		if at >= 0 && (p.Blocks[at].Section != SectionVolatile || p.Blocks[at+1].Source != SourceCOTInstruction) {
			t.Errorf("%s: block %+v, then %s", profile, p.Blocks[at], p.Blocks[at+1].Source)
		}
	}
}

func TestPromptReportsItsHistory(t *testing.T) {
	engine := newEngineForTest(nil, nil)
	var snap Snapshot
	for i := range 40 {
		snap.Rows = append(snap.Rows,
			Row{ID: fmt.Sprint("u", i), Position: 2 * i, Turn: i, Role: "user", Text: strings.Repeat("u", 100)},
			Row{ID: fmt.Sprint("a", i), Position: 2*i + 1, Turn: i, Role: "assistant", Text: strings.Repeat("a", 300),
				Summary: "kept", CompressedText: "short"})
	}
	pull := func(preset string) (Payload, *HistoryReport) {
		conn := testConn(8000)
		conn.Scroll.Budget = ScrollBudgetConfig{Preset: preset}
		p, err := engine.Pull(context.Background(), &memSource{snap: snap}, PullRequest{
			Window: Window{ChatID: preset, Main: Main{Kind: MainText, Text: "I nod."}}, Connection: conn,
		})
		if err != nil {
			t.Fatal(err)
		}
		return p, p.Budget.History
	}
	p, got := pull("balanced")
	if got.COT.Turns == 0 || got.Compressed.Turns == 0 || got.Verbatim.Turns == 0 || got.WithoutCOT != 0 || got.LastTurn != 39 {
		t.Fatalf("balanced report = %+v", got)
	}
	sent := 0
	for _, b := range p.Blocks {
		if b.Source == SourceSummaryHead || b.Source == SourceChatTurn {
			sent += b.Tokens
		}
	}
	if sum := got.COT.Tokens + got.Compressed.Tokens + got.Verbatim.Tokens; sum != sent {
		t.Fatalf("parts = %d tokens, history = %d", sum, sent)
	}
	if _, got = pull("traditional"); got.COT.Turns+got.Compressed.Turns != 0 || got.Verbatim.Turns != 40-got.FirstTurn {
		t.Fatalf("traditional report = %+v", got)
	}
}
