package lorebooks_test

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/lorebooks"
)

func ptrBool(v bool) *bool        { return &v }
func ptrInt(v int) *int           { return &v }
func ptrFloat(v float64) *float64 { return &v }

func fixed(v float64) func() float64 { return func() float64 { return v } }

func mustEntry(t *testing.T, name string, spec lorebooks.Spec) lorebooks.Entry {
	t.Helper()
	if spec.Keyword == nil {
		spec.Keyword = &lorebooks.Keyword{List: []string{"gate"}}
	}
	e, err := spec.Normalize(name)
	if err != nil {
		t.Fatalf("normalize %q: %v", name, err)
	}
	e.Home = lorebooks.HomeChat
	return e
}

// TestTag pins the short anchor format [G#,R#].
func TestTag(t *testing.T) {
	t.Parallel()
	if got := lorebooks.Tag(lorebooks.HomeChat, 12); got != "[G1,R12]" {
		t.Fatalf("chat tag = %q", got)
	}
	if got := lorebooks.Tag(lorebooks.HomeUniverse, 3); got != "[G2,R3]" {
		t.Fatalf("universe tag = %q", got)
	}
	if got := (lorebooks.Entry{Home: lorebooks.HomeUser, ID: 7}).Tag(); got != "[G4,R7]" {
		t.Fatalf("entry tag = %q", got)
	}
}

// TestNormalizeDefaults pins documented defaults.
func TestNormalizeDefaults(t *testing.T) {
	t.Parallel()
	e := mustEntry(t, "Gate", lorebooks.Spec{Description: "The gate is sealed."})
	if !e.Enabled || e.Priority != lorebooks.DefaultPriority ||
		e.MatchTurns != lorebooks.DefaultMatchTurns ||
		e.MatchTokenWindow != lorebooks.DefaultMatchTokenWindow ||
		e.TurnType != lorebooks.TurnUser || !e.Fuzzy {
		t.Fatalf("defaults wrong: %+v", e)
	}
	if !e.Scope.Chat || !e.Scope.ActiveParty || e.Scope.Instructions || e.Scope.Lorebooks {
		t.Fatalf("scope defaults wrong: %+v", e.Scope)
	}
	if _, err := (lorebooks.Spec{Description: "x"}).Normalize("no-keyword"); err == nil {
		t.Fatal("keyword block should be required")
	}
	if _, err := (lorebooks.Spec{Keyword: &lorebooks.Keyword{}}).Normalize("no-desc"); err == nil {
		t.Fatal("description should be required")
	}
	if _, err := (lorebooks.Spec{Description: "x", Keyword: &lorebooks.Keyword{}}).Normalize(""); err == nil {
		t.Fatal("name should be required")
	}
	if _, err := (lorebooks.Spec{Description: "x", Keyword: &lorebooks.Keyword{}, Probability: ptrFloat(101)}).Normalize("p"); err == nil {
		t.Fatal("probability above 100 should fail")
	}
}

// TestTriggeredKeywordFuzzyAndDisabled pins option gates.
func TestTriggeredKeywordFuzzyAndDisabled(t *testing.T) {
	t.Parallel()
	turns := []lorebooks.Turn{{ID: 1, Text: "The Northern Gate is sealed.", Role: "user", Tokens: 10}}
	ctx := lorebooks.Context{Chat: turns, CurrentTurn: 1}
	gate := mustEntry(t, "Gate", lorebooks.Spec{Description: "sealed", Keyword: &lorebooks.Keyword{List: []string{"northern gate"}}})
	if !gate.Triggered(ctx, "") {
		t.Fatal("keyword should match case-insensitively")
	}
	gate.Enabled = false
	if gate.Triggered(ctx, "") {
		t.Fatal("disabled entry should not trigger")
	}
	gate.Enabled = true
	gate.Keywords = []string{"southern"}
	if gate.Triggered(ctx, "") {
		t.Fatal("missing keyword should not trigger")
	}
	// Fuzzy: one typo in a 5+ character word still matches.
	gate.Keywords = []string{"northen"}
	gate.Fuzzy = true
	if !gate.Triggered(ctx, "") {
		t.Fatal("fuzzy keyword should tolerate a typo")
	}
	gate.Fuzzy = false
	if gate.Triggered(ctx, "") {
		t.Fatal("fuzzy=false must be exact")
	}
}

// TestTurnTypeWindowAndCadence pins the match-window controls.
func TestTurnTypeWindowAndCadence(t *testing.T) {
	t.Parallel()
	user := &[]int64{0}[0]
	member := &[]int64{1}[0]
	turns := []lorebooks.Turn{
		{ID: 1, Text: "user gate", Role: "user", Member: user, Tokens: 5},
		{ID: 2, Text: "universe gate", Role: "assistant", Member: user, Tokens: 5},
		{ID: 3, Text: "party gate", Role: "assistant", Member: member, Origin: "party", Tokens: 5},
	}
	ctx := lorebooks.Context{Chat: turns, CurrentTurn: 3}
	spec := lorebooks.Spec{
		Description: "x", Keyword: &lorebooks.Keyword{List: []string{"gate"}},
		TurnType: lorebooks.TurnUser,
	}
	gate := mustEntry(t, "Gate", spec)
	if !gate.Triggered(ctx, "") {
		t.Fatal("user turn should match")
	}
	gate.TurnType = lorebooks.TurnUniverse
	if !gate.Triggered(ctx, "") {
		t.Fatal("universe turn should match")
	}
	// Window of one turn sees only the party turn; universe filter misses.
	empty := lorebooks.Context{Chat: turns[2:], CurrentTurn: 3}
	if gate.Triggered(empty, "") {
		t.Fatal("universe filter should ignore the party row")
	}
	// Turn-count cadence.
	gate = mustEntry(t, "Cadence", lorebooks.Spec{
		Description: "x", Keyword: &lorebooks.Keyword{List: []string{"gate"}},
		TurnType: lorebooks.TurnAny, OnTurnCount: ptrInt(2),
	})
	if gate.Triggered(ctx, "") {
		t.Fatal("turn 3 should miss cadence 2")
	}
	ctx.CurrentTurn = 4
	if !gate.Triggered(ctx, "") {
		t.Fatal("turn 4 should hit cadence 2")
	}
}

// TestEvaluatePlacements pins static/transient and probability as the
// final gate.
func TestEvaluatePlacements(t *testing.T) {
	t.Parallel()
	turns := []lorebooks.Turn{{ID: 1, Text: "the gate opens", Role: "user", Tokens: 5}}
	ctx := lorebooks.Context{Chat: turns, CurrentTurn: 1}
	entries := []lorebooks.Entry{
		mustEntry(t, "always", lorebooks.Spec{Description: "A", Keyword: &lorebooks.Keyword{}}),
		mustEntry(t, "kw", lorebooks.Spec{Description: "B", Keyword: &lorebooks.Keyword{List: []string{"gate"}}}),
		mustEntry(t, "transient", lorebooks.Spec{Description: "C", Transient: true, Keyword: &lorebooks.Keyword{List: []string{"gate"}}}),
		mustEntry(t, "maybe", lorebooks.Spec{Description: "D", Probability: ptrFloat(50), Keyword: &lorebooks.Keyword{List: []string{"gate"}}}),
	}
	for i := range entries {
		entries[i].ID = int64(i + 1)
	}
	matches := lorebooks.Evaluate(entries, ctx, fixed(0.4), nil)
	byName := map[string]lorebooks.Match{}
	for _, m := range matches {
		byName[m.Entry.Name] = m
	}
	if byName["always"].Placement != lorebooks.PlacementStatic {
		t.Fatalf("always placement = %+v", byName["always"])
	}
	if byName["kw"].Placement != lorebooks.PlacementStatic {
		t.Fatalf("kw placement = %+v", byName["kw"])
	}
	if byName["transient"].Placement != lorebooks.PlacementTransient {
		t.Fatalf("transient placement = %+v", byName["transient"])
	}
	if byName["maybe"].Placement != lorebooks.PlacementTransient {
		t.Fatalf("probability placement = %+v", byName["maybe"])
	}
	// Failed roll drops only the probability entry.
	matches = lorebooks.Evaluate(entries, ctx, fixed(0.6), nil)
	for _, m := range matches {
		if m.Entry.Name == "maybe" {
			t.Fatal("failed probability roll should drop the entry")
		}
	}
}

// TestRecursion pins scope.lorebooks and recursion levels.
func TestRecursion(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "you enter the cave", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	root := mustEntry(t, "cave", lorebooks.Spec{
		Description: "The cave holds a sealed gate.",
		Keyword:     &lorebooks.Keyword{List: []string{"cave"}},
	})
	root.ID = 1
	child := mustEntry(t, "gate", lorebooks.Spec{
		Description: "The gate answers to the old oath.",
		Keyword:     &lorebooks.Keyword{List: []string{"sealed gate"}},
		Scope:       lorebooks.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1)},
	})
	child.ID = 2
	matches := lorebooks.Evaluate([]lorebooks.Entry{root, child}, ctx, nil, nil)
	if len(matches) != 2 {
		t.Fatalf("recursive match missing: %+v", matches)
	}
}

// TestCooldown gates repeat triggers.
func TestCooldown(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "gate", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	entry := mustEntry(t, "gate", lorebooks.Spec{
		Description: "x", Keyword: &lorebooks.Keyword{List: []string{"gate"}},
		MatchCooldown: ptrInt(3),
	})
	state := map[string]int64{}
	if got := lorebooks.Evaluate([]lorebooks.Entry{entry}, ctx, nil, state); len(got) != 1 {
		t.Fatal("first trigger should fire")
	}
	if got := lorebooks.Evaluate([]lorebooks.Entry{entry}, ctx, nil, state); len(got) != 0 {
		t.Fatal("cooldown should suppress the repeat")
	}
	ctx.CurrentTurn = 4
	ctx.Chat = append(ctx.Chat, lorebooks.Turn{ID: 2, Text: "gate", Role: "user", Tokens: 5})
	if got := lorebooks.Evaluate([]lorebooks.Entry{entry}, ctx, nil, state); len(got) != 1 {
		t.Fatal("cooldown should expire")
	}
}

// TestRenderBaked pins the hierarchical consolidated block.
func TestRenderBaked(t *testing.T) {
	t.Parallel()
	entries := []lorebooks.Entry{
		{Home: lorebooks.HomeUniverse, ID: 1, Description: "Universe lore"},
		{Home: lorebooks.HomeChat, ID: 4, Description: "Chat lore C"},
		{Home: lorebooks.HomeChat, ID: 3, Description: "Chat lore A"},
	}
	got := lorebooks.RenderBaked(entries)
	want := "# References\n\n## G1\n\n### R3\nChat lore A\n\n### R4\nChat lore C\n\n## G2\n\n### R1\nUniverse lore"
	if got != want {
		t.Fatalf("RenderBaked:\n%s\nwant:\n%s", got, want)
	}
	if lorebooks.RenderBaked(nil) != "" {
		t.Fatal("empty render should be empty")
	}
}

// TestRenderAppendUpdateTransient pins the compact directive formats.
func TestRenderAppendUpdateTransient(t *testing.T) {
	t.Parallel()
	e := lorebooks.Entry{Home: lorebooks.HomeChat, ID: 9, Description: " The gate is sealed. "}
	if got := lorebooks.RenderAppend(e); got != "[G1,R9]\nThe gate is sealed." {
		t.Fatalf("append = %q", got)
	}
	if got := lorebooks.RenderUpdate(e); got != "[G1,R9]\n(Updated) The gate is sealed." {
		t.Fatalf("update = %q", got)
	}
	got := lorebooks.RenderTransient([]lorebooks.Entry{e})
	if !strings.Contains(got, "# Transient References") || !strings.Contains(got, "[G1,R9]") {
		t.Fatalf("transient render = %q", got)
	}
}
