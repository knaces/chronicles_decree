package scroll

import (
	"testing"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/storage"
)

// mainRows is one two-round chat: user/assistant per round.
func mainRows() []storage.ChatTurn {
	return []storage.ChatTurn{
		{ID: 1, Role: "user", Position: 1000, Text: "hello"},
		{ID: 2, Role: "assistant", Position: 2000, Text: "reply one", Meta: storage.TurnMeta{Slot: "main"}},
		{ID: 3, Role: "user", Position: 3000, Text: "second"},
		{ID: 4, Role: "assistant", Position: 4000, Text: "reply two", Meta: storage.TurnMeta{Slot: "main"}},
	}
}

// TestResolveMainKinds pins the three history/CT selections.
func TestResolveMainKinds(t *testing.T) {
	t.Parallel()
	rows := mainRows()
	counter := runeCounter{}

	// MainText: every row is history; the text is the synthetic user main and
	// the current turn.
	text := resolveMain(rows, Main{Kind: MainText, Text: "new prompt"}, counter, GroupFullRound)
	if len(text.history) != len(rows) {
		t.Fatalf("main text history = %d rows, want all %d", len(text.history), len(rows))
	}
	if text.ct != len("new prompt") {
		t.Fatalf("main text CT = %d, want %d", text.ct, len("new prompt"))
	}
	if text.mrtEnd != len(text.groups) {
		t.Fatalf("main text MRT end = %d, want %d (the previous user group is recent)", text.mrtEnd, len(text.groups))
	}
	if len(text.blocks) != 1 || text.blocks[0].Role != "user" || text.blocks[0].Text != "new prompt" {
		t.Fatalf("main text blocks = %+v", text.blocks)
	}
	if text.blocks[0].Section != SectionVolatile || text.blocks[0].Source != SourceTransientTurn {
		t.Fatalf("main block identity = %+v", text.blocks[0])
	}

	// A referenced user boundary: history stops before it, the boundary is the
	// main, and it is the current turn.
	userRef := resolveMain(rows, Main{Kind: MainTurnRefs, TurnIDs: []int64{3}}, counter, GroupFullRound)
	if len(userRef.history) != 2 || userRef.history[1].ID != 2 {
		t.Fatalf("user-ref history = %+v, want rows 1-2", userRef.history)
	}
	if len(userRef.blocks) != 1 || userRef.blocks[0].Role != "user" || userRef.blocks[0].TurnID != 3 {
		t.Fatalf("user-ref blocks = %+v", userRef.blocks)
	}
	if userRef.ct != len("second") {
		t.Fatalf("user-ref CT = %d, want %d", userRef.ct, len("second"))
	}
	if userRef.mrtEnd != len(userRef.groups) {
		t.Fatalf("user-ref MRT end = %d, want %d", userRef.mrtEnd, len(userRef.groups))
	}

	// A referenced assistant row: history stops before it, CT stays the last
	// user row, and the main is assistant.
	asstRef := resolveMain(rows, Main{Kind: MainTurnRefs, TurnIDs: []int64{4}}, counter, GroupFullRound)
	if len(asstRef.history) != 3 || asstRef.history[2].ID != 3 {
		t.Fatalf("assistant-ref history = %+v, want rows 1-3", asstRef.history)
	}
	if len(asstRef.blocks) != 1 || asstRef.blocks[0].Role != "assistant" || asstRef.blocks[0].Text != "reply two" {
		t.Fatalf("assistant-ref blocks = %+v", asstRef.blocks)
	}
	if asstRef.ct != len("second") {
		t.Fatalf("assistant-ref CT = %d, want the last user row %d", asstRef.ct, len("second"))
	}
	if asstRef.mrtEnd != 1 {
		t.Fatalf("assistant-ref MRT end = %d, want 1 (the last user group)", asstRef.mrtEnd)
	}

	// Multiple refs keep caller order and roles.
	multi := resolveMain(rows, Main{Kind: MainTurnRefs, TurnIDs: []int64{4, 2}}, counter, GroupFullRound)
	if len(multi.blocks) != 2 || multi.blocks[0].TurnID != 4 || multi.blocks[1].TurnID != 2 {
		t.Fatalf("multi-ref blocks = %+v", multi.blocks)
	}
	if len(multi.history) != 1 || multi.history[0].ID != 1 {
		t.Fatalf("multi-ref history = %+v, want row 1 (earliest ref is 2)", multi.history)
	}

	// Continue: no strip, the directive is a transient user block after the
	// tail, and the CT stays the newest user row.
	cont := resolveMain(rows, Main{Kind: MainContinue}, counter, GroupFullRound)
	if len(cont.history) != len(rows) {
		t.Fatalf("continue history = %d, want all %d", len(cont.history), len(rows))
	}
	if len(cont.blocks) != 0 {
		t.Fatalf("empty continue directive produced %+v", cont.blocks)
	}
	if cont.ct != len("second") || cont.mrtEnd != 1 {
		t.Fatalf("continue CT/MRT = %d/%d, want %d/1", cont.ct, cont.mrtEnd, len("second"))
	}
	directive := resolveMain(rows, Main{Kind: MainContinue, Text: "keep going"}, counter, GroupFullRound)
	if len(directive.blocks) != 1 || directive.blocks[0].Role != "user" || directive.blocks[0].Text != "keep going" {
		t.Fatalf("continue directive = %+v", directive.blocks)
	}
}

// TestGreetingBoundaryGrouping pins that a greeting row opens its own logical
// turn in full_round, so a greeting appended after a user row never joins that
// prompt's group.
func TestGreetingBoundaryGrouping(t *testing.T) {
	t.Parallel()
	rows := []storage.ChatTurn{
		{ID: 1, Role: "user", Position: 1000, Text: "prompt", Meta: storage.TurnMeta{OwnerKind: "user"}},
		{ID: 2, Role: "assistant", Position: 2000, Text: "reply", Meta: storage.TurnMeta{Slot: "main"}},
		{ID: 3, Role: "assistant", Position: 3000, Text: "opener", Origin: "greeting", Meta: storage.TurnMeta{Slot: "greeting", OwnerKind: "greeting"}},
	}
	groups := groupTurns(rows, GroupFullRound)
	if len(groups) != 2 {
		t.Fatalf("groups = %d, want the prompt group plus the greeting group: %+v", len(groups), groups)
	}
	if len(groups[0]) != 2 || len(groups[1]) != 1 || groups[1][0].ID != 3 {
		t.Fatalf("grouping = %+v, want [1 2] [3]", groups)
	}
	// The greeting is never the current turn; with a continue pull the CT is
	// the user row and the greeting sits after it in the volatile tail.
	plan := resolveMain(rows, Main{Kind: MainContinue}, runeCounter{}, GroupFullRound)
	if plan.ct != len("prompt") {
		t.Fatalf("CT = %d, want the user row %d", plan.ct, len("prompt"))
	}
	if plan.mrtEnd != 0 || len(plan.groups) != 2 {
		t.Fatalf("MRT end = %d of %d groups, want the user group", plan.mrtEnd, len(plan.groups))
	}
}

// TestAllocateBudgetConsumesMain pins that the resolved main is charged to the
// budget and kept out of history, ready for the profile seam.
func TestAllocateBudgetConsumesMain(t *testing.T) {
	t.Parallel()
	rows := mainRows()
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnTokens = 100
		b.RecentRounds = 1
	})
	plan := resolveMain(rows, Main{Kind: MainTurnRefs, TurnIDs: []int64{4}}, runeCounter{}, GroupFullRound)
	scrollBlocks, volBlocks, _, report := allocateBudget(plan, runeCounter{}, 10000, cfg, 0, 0, 0, 0)

	if len(plan.blocks) != 1 || plan.blocks[0].Text != "reply two" || plan.blocks[0].Role != "assistant" {
		t.Fatalf("plan main = %+v", plan.blocks)
	}
	for _, block := range append(scrollBlocks, volBlocks...) {
		if block.TurnID == 4 {
			t.Fatalf("the referenced row leaked into history: %+v", block)
		}
		if block.Source == SourceTransientTurn {
			t.Fatalf("the main leaked into the history blocks: %+v", block)
		}
	}
	if report.Hard.CurrentTurn != len("second") {
		t.Fatalf("CT = %d, want %d", report.Hard.CurrentTurn, len("second"))
	}
}
