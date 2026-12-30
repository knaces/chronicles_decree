package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/regex"
)

func TestGroupRowsModesAndGreeting(t *testing.T) {
	rows := []Row{
		{ID: "1", Role: "user", Origin: "normal"},
		{ID: "2", Role: "assistant", Member: "1", Origin: "party"},
		{ID: "3", Role: "assistant", Member: "2", Origin: "party"},
		{ID: "4", Role: "assistant"}, // main/universe row
		{ID: "5", Role: "user"},
		{ID: "6", Role: "assistant", Member: "1", Origin: "party"},
		{ID: "7", Role: "assistant", Origin: "greeting"},
	}
	full := GroupRows(rows, GroupingFullRound)
	if len(full) != 3 {
		t.Fatalf("full_round groups = %d, want 3", len(full))
	}
	if len(full[0]) != 4 || len(full[1]) != 2 || len(full[2]) != 1 || full[2][0].ID != "7" {
		t.Fatalf("full_round grouping = %+v", full)
	}
	party := GroupRows(rows, GroupingPartyRows)
	if len(party) != 4 {
		t.Fatalf("party_rows groups = %d, want 4", len(party))
	}
	if len(party[1]) != 1 || party[1][0].ID != "4" {
		t.Fatalf("party_rows main singleton = %+v", party[1])
	}
	if len(party[2]) != 2 || party[2][0].ID != "5" || party[2][1].ID != "6" {
		t.Fatalf("party_rows after main = %+v", party[2])
	}
	if len(party[3]) != 1 || party[3][0].ID != "7" {
		t.Fatalf("greeting singleton = %+v", party[3])
	}
	// A greeting after a user row in full_round never joins the user's group.
	greetAfter := []Row{
		{ID: "1", Role: "user", Origin: "normal"},
		{ID: "2", Role: "assistant", Origin: "normal"},
		{ID: "3", Role: "assistant", Origin: "greeting"},
	}
	g := GroupRows(greetAfter, GroupingFullRound)
	if len(g) != 2 || len(g[0]) != 2 || g[1][0].ID != "3" {
		t.Fatalf("greeting boundary = %+v", g)
	}

	// Grouping default resolution (window > chat > profile).
	win := Window{Grouping: GroupingFullRound}
	if got, err := ResolveGrouping(win, ChatSettings{Grouping: GroupingPartyRows}, ScrollSettings{TurnGrouping: GroupingPartyRows}, ProfilePartyShort); err != nil || got != GroupingFullRound {
		t.Fatalf("explicit window grouping = %q err=%v", got, err)
	}
	if got, err := ResolveGrouping(Window{}, ChatSettings{}, ScrollSettings{TurnGrouping: GroupingFullRound, PartyTurnGrouping: GroupingPartyRows}, ProfilePartyShort); err != nil || got != GroupingPartyRows {
		t.Fatalf("party-short default grouping = %q err=%v", got, err)
	}
	if got, err := ResolveGrouping(Window{}, ChatSettings{}, ScrollSettings{TurnGrouping: GroupingFullRound, PartyTurnGrouping: GroupingPartyRows}, ProfileScene); err != nil || got != GroupingFullRound {
		t.Fatalf("scene default grouping = %q err=%v", got, err)
	}
	if _, err := ResolveGrouping(Window{Grouping: "bogus"}, ChatSettings{}, ScrollSettings{}, ProfileScene); err == nil {
		t.Fatal("invalid grouping accepted")
	}
}

func TestResolveMainKinds(t *testing.T) {
	rows := []Row{
		{ID: "1", Position: 1, Role: "user", Text: "hello"},
		{ID: "2", Position: 2, Role: "assistant", Text: "reply one"},
		{ID: "3", Position: 3, Role: "user", Text: "second"},
		{ID: "4", Position: 4, Role: "assistant", Text: "reply two"},
	}
	count := func(s string) int { return len([]rune(s)) }

	text := ResolveMain(Main{Kind: MainText, Text: "new prompt"}, rows, GroupingFullRound, count)
	if len(text.History) != len(rows) {
		t.Fatalf("main text history = %d, want all %d", len(text.History), len(rows))
	}
	if text.CT != len("new prompt") {
		t.Fatalf("main text CT = %d", text.CT)
	}
	if text.MRTEnd != len(text.Groups) {
		t.Fatalf("main text MRT end = %d, want %d", text.MRTEnd, len(text.Groups))
	}
	if len(text.Blocks) != 1 || text.Blocks[0].Role != "user" || text.Blocks[0].Text != "new prompt" {
		t.Fatalf("main text blocks = %+v", text.Blocks)
	}

	userRef := ResolveMain(Main{Kind: MainTurnRefs, TurnIDs: []string{"3"}}, rows, GroupingFullRound, count)
	if len(userRef.History) != 2 || userRef.History[1].ID != "2" {
		t.Fatalf("user-ref history = %+v", userRef.History)
	}
	if len(userRef.Blocks) != 1 || userRef.Blocks[0].Role != "user" || userRef.Blocks[0].TurnID != "3" {
		t.Fatalf("user-ref blocks = %+v", userRef.Blocks)
	}
	if userRef.CT != len("second") || userRef.MRTEnd != len(userRef.Groups) {
		t.Fatalf("user-ref CT/MRT = %d/%d", userRef.CT, userRef.MRTEnd)
	}

	asstRef := ResolveMain(Main{Kind: MainTurnRefs, TurnIDs: []string{"4"}}, rows, GroupingFullRound, count)
	if len(asstRef.History) != 3 || asstRef.History[2].ID != "3" {
		t.Fatalf("assistant-ref history = %+v", asstRef.History)
	}
	if len(asstRef.Blocks) != 1 || asstRef.Blocks[0].Role != "assistant" || asstRef.Blocks[0].Text != "reply two" {
		t.Fatalf("assistant-ref blocks = %+v", asstRef.Blocks)
	}
	if asstRef.CT != len("second")+len("reply two") || asstRef.MRTEnd != 1 {
		t.Fatalf("assistant-ref CT/MRT = %d/%d", asstRef.CT, asstRef.MRTEnd)
	}

	multi := ResolveMain(Main{Kind: MainTurnRefs, TurnIDs: []string{"4", "2", "missing"}}, rows, GroupingFullRound, count)
	if len(multi.Blocks) != 2 || multi.Blocks[0].TurnID != "4" || multi.Blocks[1].TurnID != "2" {
		t.Fatalf("multi-ref blocks = %+v", multi.Blocks)
	}
	if len(multi.History) != 1 || multi.History[0].ID != "1" {
		t.Fatalf("multi-ref history = %+v", multi.History)
	}

	cont := ResolveMain(Main{Kind: MainContinue}, rows, GroupingFullRound, count)
	if len(cont.History) != len(rows) || len(cont.Blocks) != 0 {
		t.Fatalf("continue = history %d blocks %+v", len(cont.History), cont.Blocks)
	}
	if cont.CT != len("second")+len("reply two") || cont.MRTEnd != 1 {
		t.Fatalf("continue CT/MRT = %d/%d", cont.CT, cont.MRTEnd)
	}
	directive := ResolveMain(Main{Kind: MainContinue, Text: "keep going"}, rows, GroupingFullRound, count)
	if len(directive.Blocks) != 1 || directive.Blocks[0].Role != "user" || directive.Blocks[0].Text != "keep going" {
		t.Fatalf("continue directive = %+v", directive.Blocks)
	}

	// Greeting is a singleton boundary and never the current turn.
	greetRows := []Row{
		{ID: "1", Role: "user", Text: "prompt"},
		{ID: "2", Role: "assistant", Text: "reply"},
		{ID: "3", Role: "assistant", Origin: "greeting", Text: "opener"},
	}
	gp := ResolveMain(Main{Kind: MainContinue}, greetRows, GroupingFullRound, count)
	if gp.CT != len("prompt")+len("reply")+len("opener") || gp.MRTEnd != 0 || len(gp.Groups) != 2 {
		t.Fatalf("greeting main plan = CT %d MRTEnd %d groups %d", gp.CT, gp.MRTEnd, len(gp.Groups))
	}

	// Main key gates only; text/kind/refs change it.
	if (Main{Kind: MainContinue}).Key() == (Main{Kind: MainText, Text: "x"}).Key() {
		t.Fatal("main key ignored kind/text")
	}
	if (Main{Kind: MainTurnRefs, TurnIDs: []string{"1"}}).Key() == (Main{Kind: MainTurnRefs, TurnIDs: []string{"2"}}).Key() {
		t.Fatal("main key ignored turn order/ids")
	}
}

func TestRenderMessagesContract(t *testing.T) {
	engine, errs := regex.Compile([]regex.Rule{
		{Name: "a2A", Find: "alpha", Replace: "ALPHA", Targets: []string{regex.TargetUserMessage}, Instruction: true},
		{Name: "hist", Find: "OLD", Replace: "", Targets: []string{regex.TargetUserMessage}, History: true, OlderThan: intPtr(1)},
		{Name: "macro-in-replace", Find: "beta", Replace: "{{user}}", Targets: []string{regex.TargetUserMessage}, Instruction: true},
	})
	if len(errs) > 0 {
		t.Fatalf("compile: %v", errs)
	}
	blocks := []Block{
		{Source: SourceCardInstruction, Role: "system", Text: "alpha {{user}} {{allparty}} {{image_model}}"},
		{Source: SourceChatDefine, Role: "system", Text: "beta"},
		{Source: SourceChatTurn, Role: "user", Text: "hello OLD"},
		{Source: SourceChatTurn, Role: "user", Text: "   "},
		{Source: SourceChatTurn, Role: "assistant", Text: "OLD reply"},
		{Source: SourceChatTurn, Role: "user", Text: "newest"},
		{Source: SourceActionWriter, Role: "tool", Text: "gamma"},
		{Source: SourceUniversePrompt, Role: "user", Text: "tail"},
	}
	msgs := RenderMessages(blocks, RenderRules{
		User: "Knace", ImageModel: "img-1",
		Roster: []string{"Knace", "Mira"}, HasUser: true,
		Regex: engine,
	})
	if len(msgs) != 6 {
		t.Fatalf("messages = %d, want 6: %+v", len(msgs), msgs)
	}
	if msgs[0].Role != "system" || msgs[0].Content != "ALPHA Knace Knace, Mira img-1\n\n{{user}}" {
		// Request regex runs after macro expansion and its replacement is not
		// re-expanded recursively: beta -> {{user}} stays literal.
		t.Fatalf("system merge/macro/regex = %q", msgs[0].Content)
	}
	if msgs[1].Role != "user" || msgs[1].Content != "hello" {
		t.Fatalf("user/history older_than = %+v", msgs[1])
	}
	if msgs[2].Role != "assistant" || msgs[2].Content != "OLD reply" {
		t.Fatalf("history newest-window = %+v", msgs[2])
	}
	if msgs[3].Role != "user" || msgs[3].Content != "newest" {
		t.Fatalf("newest user = %+v", msgs[3])
	}
	if msgs[4].Role != "system" || msgs[4].Content != "gamma" {
		t.Fatalf("role clamp = %+v", msgs[4])
	}
	if msgs[5].Role != "user" || msgs[5].Content != "tail" {
		t.Fatalf("tail = %+v", msgs[5])
	}

	// FinalRole rewrites the trailing instruction block and merges roles.
	finalBlocks := []Block{
		{Source: SourceChatTurn, Role: "user", Text: "prompt"},
		{Source: SourceActionWriter, Role: "system", Text: "rule"},
		{Source: SourceUniversePrompt, Role: "user", Text: "instruct"},
	}
	withMain := append(append([]Block(nil), finalBlocks...), Block{Source: SourceTransientTurn, Role: "user", Text: "main"})
	final := RenderMessages(withMain, RenderRules{FinalRole: "system"})
	if len(final) != 3 {
		t.Fatalf("final role messages = %d: %+v", len(final), final)
	}
	if final[1].Role != "system" || !strings.HasSuffix(final[1].Content, "rule\n\ninstruct") {
		t.Fatalf("final role/merge = %+v", final)
	}
	// With no main after it, the instruction is the request and stays a user
	// message.
	closing := RenderMessages(finalBlocks, RenderRules{FinalRole: "system"})
	if last := closing[len(closing)-1]; last.Role != "user" || last.Content != "instruct" {
		t.Fatalf("closing instruction = %+v", closing)
	}
	def := RenderMessages(finalBlocks, RenderRules{})
	if def[len(def)-1].Role != "user" {
		t.Fatalf("default final role changed = %+v", def)
	}
	// Chat turn tail is never converted.
	turnTail := RenderMessages([]Block{{Source: SourceChatTurn, Role: "user", Text: "current"}}, RenderRules{FinalRole: "system"})
	if len(turnTail) != 1 || turnTail[0].Role != "user" {
		t.Fatalf("chat turn rewritten = %+v", turnTail)
	}

	// Empty role clamps to user; unknown clamps to system.
	clamped := RenderMessages([]Block{
		{Source: SourceCardInstruction, Role: "", Text: "a"},
		{Source: SourceCardInstruction, Role: "tool", Text: "b"},
	}, RenderRules{})
	if len(clamped) != 2 || clamped[0].Role != "user" || clamped[1].Role != "system" {
		t.Fatalf("role clamp = %+v", clamped)
	}
	// Speaker tags: >1 named members tag known member; a single name does not.
	tagBlocks := []Block{{Source: SourceChatTurn, Role: "assistant", Member: "2", Text: "old line"}}
	tagged := RenderMessages(tagBlocks, RenderRules{Names: map[string]string{"1": "Knace", "2": "Mira"}})
	if len(tagged) != 1 || tagged[0].Content != "Mira: old line" {
		t.Fatalf("speaker tag = %+v", tagged)
	}
	// The name it was written under goes before the member's name of today.
	tagBlocks[0].Speaker = "Guard"
	named := RenderMessages(tagBlocks, RenderRules{Names: map[string]string{"1": "Knace", "2": "Mira"}})
	if named[0].Content != "Guard: old line" {
		t.Fatalf("speaker of the row = %+v", named)
	}
	untagged := RenderMessages(tagBlocks, RenderRules{Names: map[string]string{"2": "Mira"}})
	if untagged[0].Content != "old line" {
		t.Fatalf("single-member tag = %+v", untagged)
	}
}

func intPtr(v int) *int { return &v }
