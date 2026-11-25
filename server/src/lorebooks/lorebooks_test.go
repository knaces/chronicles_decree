package lorebooks_test

import (
	"encoding/json"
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
	if spec.Match == nil || spec.Match.Keyword == nil {
		if spec.Match == nil {
			spec.Match = &lorebooks.MatchSpec{}
		}
		spec.Match.Keyword = &lorebooks.Keyword{List: []string{"gate"}}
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
	if _, err := (lorebooks.Spec{Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{}}}).Normalize("no-desc"); err == nil {
		t.Fatal("description should be required")
	}
	// A missing keyword block is just "no keyword method"; probability is
	// a configured trigger path, so probability-only entries are valid.
	probOnly, err := (lorebooks.Spec{Description: "x", Probability: ptrFloat(40)}).Normalize("prob-only")
	if err != nil {
		t.Fatalf("probability-only entry should normalize: %v", err)
	}
	if len(probOnly.Keywords) != 0 || probOnly.Probability != 40 {
		t.Fatalf("probability-only entry = %+v", probOnly)
	}
	if _, err := (lorebooks.Spec{Description: "x", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{}}}).Normalize(""); err == nil {
		t.Fatal("name should be required")
	}
	if _, err := (lorebooks.Spec{Description: "x", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{}}, Probability: ptrFloat(101)}).Normalize("p"); err == nil {
		t.Fatal("probability above 100 should fail")
	}
}

// TestTriggeredKeywordFuzzyAndDisabled pins option gates.
func TestTriggeredKeywordFuzzyAndDisabled(t *testing.T) {
	t.Parallel()
	turns := []lorebooks.Turn{{ID: 1, Text: "The Northern Gate is sealed.", Role: "user", Tokens: 10}}
	ctx := lorebooks.Context{Chat: turns, CurrentTurn: 1}
	gate := mustEntry(t, "Gate", lorebooks.Spec{Description: "sealed", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"northern gate"}}}})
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
		Description: "x", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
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
	// Conditions are OR'd: a keyword match triggers even when the
	// turn-count cadence misses.
	orGate := mustEntry(t, "OrGate", lorebooks.Spec{
		Description: "x", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
		TurnType: lorebooks.TurnAny, OnTurnCount: ptrInt(2),
	})
	ctx.CurrentTurn = 3
	if !orGate.Triggered(ctx, "") {
		t.Fatal("keyword should trigger despite a cadence miss")
	}
	ctx.CurrentTurn = 4
	if !orGate.Triggered(ctx, "") {
		t.Fatal("keyword should trigger on a cadence hit too")
	}

	// Cadence alone fires on its slot; a non-matching keyword does not.
	cadence := mustEntry(t, "Cadence", lorebooks.Spec{
		Description: "x", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"portal"}}},
		TurnType: lorebooks.TurnAny, OnTurnCount: ptrInt(2),
	})
	ctx.CurrentTurn = 3
	if cadence.Triggered(ctx, "") {
		t.Fatal("turn 3 should miss cadence 2 with no keyword match")
	}
	ctx.CurrentTurn = 4
	if !cadence.Triggered(ctx, "") {
		t.Fatal("turn 4 should hit cadence 2")
	}
}

// TestEvaluatePlacements pins static/transient placement and probability
// as an independent (last-priority) trigger path.
func TestEvaluatePlacements(t *testing.T) {
	t.Parallel()
	turns := []lorebooks.Turn{{ID: 1, Text: "the gate opens", Role: "user", Tokens: 5}}
	ctx := lorebooks.Context{Chat: turns, CurrentTurn: 1}
	entries := []lorebooks.Entry{
		mustEntry(t, "always", lorebooks.Spec{Description: "A", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{}}, OnTurnCount: ptrInt(1)}),
		mustEntry(t, "kw", lorebooks.Spec{Description: "B", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}}}),
		mustEntry(t, "transient", lorebooks.Spec{Description: "C", Transient: true, Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}}}),
		// Probability-only: no keyword condition, roll decides.
		mustEntry(t, "maybe", lorebooks.Spec{Description: "D", Probability: ptrFloat(50), Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{}}}),
		// Keyword + probability: the keyword path wins and no roll runs,
		// so a terrible probability does not suppress a keyword match.
		mustEntry(t, "kw-prob", lorebooks.Spec{Description: "E", Probability: ptrFloat(1), Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}}}),
		// No configured method: always-on (the deliberate default).
		mustEntry(t, "blank", lorebooks.Spec{Description: "F", Match: &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{}}}),
	}
	for i := range entries {
		entries[i].ID = int64(i + 1)
	}
	matches := lorebooks.Evaluate(entries, ctx, fixed(0.4))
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
	if byName["kw-prob"].Placement != lorebooks.PlacementStatic {
		t.Fatalf("keyword+probability placement = %+v", byName["kw-prob"])
	}
	if byName["blank"].Placement != lorebooks.PlacementStatic {
		t.Fatalf("no-condition entry should be always-on: %+v", byName["blank"])
	}
	// A failed roll drops only the probability-only entry.
	matches = lorebooks.Evaluate(entries, ctx, fixed(0.6))
	for _, m := range matches {
		if m.Entry.Name == "maybe" {
			t.Fatal("failed probability roll should drop the entry")
		}
	}
}

// TestProbabilityZeroDisablesMethod pins the explicit-zero rule: probability
// 0 is a configured method that is off, so it must not fall through to the
// no-method always-on default. An omitted probability still allows that
// default, and the wire form round-trips the distinction.
func TestProbabilityZeroDisablesMethod(t *testing.T) {
	t.Parallel()
	zero, err := (lorebooks.Spec{Description: "A rumor stays buried.", Probability: ptrFloat(0)}).Normalize("rumor")
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if !zero.ProbabilitySet || zero.Probability != 0 {
		t.Fatalf("explicit zero should stay set: %+v", zero)
	}
	if zero.Triggered(lorebooks.Context{}, "") {
		t.Fatal("explicit probability 0 must not trigger")
	}
	if matches := lorebooks.Evaluate([]lorebooks.Entry{zero}, lorebooks.Context{}, fixed(0)); len(matches) != 0 {
		t.Fatalf("explicit probability 0 should never roll: %+v", matches)
	}

	unset, err := (lorebooks.Spec{Description: "World rule."}).Normalize("rule")
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if unset.ProbabilitySet {
		t.Fatal("omitted probability must stay unset")
	}
	if !unset.Triggered(lorebooks.Context{}, "") {
		t.Fatal("an entry with no configured method is still always-on")
	}
	if unset.Spec().Probability != nil {
		t.Fatal("unset probability must not become explicit 0 when re-encoded")
	}
	if zero.Spec().Probability == nil || *zero.Spec().Probability != 0 {
		t.Fatal("explicit probability 0 must survive re-encoding")
	}
}

// TestProbabilityOnlyEntry pins entries without a keyword block: the only
// configured method is probability, so its roll decides the trigger.
func TestProbabilityOnlyEntry(t *testing.T) {
	t.Parallel()
	entry, err := (lorebooks.Spec{Description: "A rumor surfaces.", Probability: ptrFloat(50)}).Normalize("rumor")
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	entry.Home = lorebooks.HomeChat
	entry.ID = 1
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "nothing relevant", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	matches := lorebooks.Evaluate([]lorebooks.Entry{entry}, ctx, fixed(0.4))
	if len(matches) != 1 || matches[0].Placement != lorebooks.PlacementTransient {
		t.Fatalf("probability-only match = %+v", matches)
	}
	matches = lorebooks.Evaluate([]lorebooks.Entry{entry}, ctx, fixed(0.6))
	if len(matches) != 0 {
		t.Fatalf("failed roll = %+v", matches)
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
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"cave"}}},
	})
	root.ID = 1
	child := mustEntry(t, "gate", lorebooks.Spec{
		Description: "The gate answers to the old oath.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"sealed gate"}}},
		Scope:       lorebooks.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1)},
	})
	child.ID = 2
	matches := lorebooks.Evaluate([]lorebooks.Entry{root, child}, ctx, nil)
	if len(matches) != 2 {
		t.Fatalf("recursive match missing: %+v", matches)
	}
}

// TestUniverseTurnIndexCountsMainResponses pins the cadence basis: universe
// main responses (assistant replies to the user) are counted, the greeting is
// turn 0, and user/party rows never advance the index.
func TestUniverseTurnIndexCountsMainResponses(t *testing.T) {
	t.Parallel()
	member := &[]int64{1}[0]
	greeting := lorebooks.Turn{ID: 1, Role: "assistant", Origin: "greeting"}
	universe1 := lorebooks.Turn{ID: 2, Role: "assistant"}
	party := lorebooks.Turn{ID: 3, Role: "assistant", Member: member, Origin: "party"}
	universe2 := lorebooks.Turn{ID: 4, Role: "assistant"}
	user := lorebooks.Turn{ID: 5, Role: "user"}

	if got := lorebooks.UniverseTurnIndex(nil); got != 0 {
		t.Fatalf("empty index = %d, want 0", got)
	}
	if got := lorebooks.UniverseTurnIndex([]lorebooks.Turn{greeting}); got != 0 {
		t.Fatalf("greeting index = %d, want 0", got)
	}
	if got := lorebooks.UniverseTurnIndex([]lorebooks.Turn{greeting, user, universe1}); got != 1 {
		t.Fatalf("second universe index = %d, want 1", got)
	}
	if got := lorebooks.UniverseTurnIndex([]lorebooks.Turn{greeting, user, universe1, party, universe2, user}); got != 2 {
		t.Fatalf("third universe index = %d, want 2", got)
	}
}

// TestTurnCadenceStartsAtZero pins turn 0 (greeting) and the N-step cadence.
func TestTurnCadenceStartsAtZero(t *testing.T) {
	t.Parallel()
	everyOne := mustEntry(t, "one", lorebooks.Spec{
		Description: "x", OnTurnCount: ptrInt(1),
	})
	everyTwo := mustEntry(t, "two", lorebooks.Spec{
		Description: "x", OnTurnCount: ptrInt(2),
	})
	fired := func(e lorebooks.Entry, turn int) bool {
		return e.Triggered(lorebooks.Context{CurrentTurn: turn}, "")
	}
	if !fired(everyOne, 0) {
		t.Fatal("turn count 1 should fire at turn 0")
	}
	if !fired(everyTwo, 0) || fired(everyTwo, 1) || !fired(everyTwo, 2) || fired(everyTwo, 3) {
		t.Fatal("turn count 2 should fire at 0, 2, 4")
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

// TestSelectorCostMatchesRender pins the writer/selector seam: the selectors
// charge the exported header plus every line the renderer writes (the renderer
// trims only the final newline), so budget math and output cannot drift.
func TestSelectorCostMatchesRender(t *testing.T) {
	t.Parallel()
	count := func(s string) int { return len([]rune(s)) }
	if lorebooks.BakedHeader != "# References\n" ||
		lorebooks.TransientHeader != "# Transient References\n" {
		t.Fatalf("headers = %q, %q", lorebooks.BakedHeader, lorebooks.TransientHeader)
	}

	baked := []lorebooks.Entry{
		{Home: lorebooks.HomeChat, ID: 1, Name: "a", Description: "One."},
		{Home: lorebooks.HomeChat, ID: 2, Name: "b", Description: "Two."},
		{Home: lorebooks.HomeUniverse, ID: 3, Name: "c", Description: "Three."},
	}
	selected, used, _ := lorebooks.SelectBaked(baked, count, -1)
	if len(selected) != len(baked) {
		t.Fatalf("selected %d/%d", len(selected), len(baked))
	}
	if rendered := count(lorebooks.RenderBaked(selected)); used != rendered+1 {
		t.Fatalf("baked used = %d, rendered = %d; want used = rendered+1", used, rendered)
	}

	transient := []lorebooks.Entry{
		{Home: lorebooks.HomeChat, ID: 4, Name: "t1", Description: "Alpha."},
		{Home: lorebooks.HomeChat, ID: 5, Name: "t2", Description: "Beta."},
	}
	selected, used, _ = lorebooks.SelectTransient(transient, count, -1)
	if rendered := count(lorebooks.RenderTransient(selected)); used != rendered+1 {
		t.Fatalf("transient used = %d, rendered = %d; want used = rendered+1", used, rendered)
	}
}

// TestRenderBakedLimit pins priority-based inclusion and compressed text.
func TestRenderBakedLimit(t *testing.T) {
	t.Parallel()
	entries := []lorebooks.Entry{
		{Home: lorebooks.HomeChat, ID: 1, Name: "low", Priority: 20, Description: "Low priority lore."},
		{Home: lorebooks.HomeChat, ID: 2, Name: "high", Priority: 1, Description: "High priority lore."},
		{Home: lorebooks.HomeChat, ID: 3, Name: "compressed", Priority: 2,
			Description: "Long original text.", Compressed: "Short."},
	}
	text, used, dropped := lorebooks.RenderBakedLimit(entries, func(s string) int { return len([]rune(s)) }, 80)
	if used > 80 {
		t.Fatalf("used = %d, want <= 80", used)
	}
	if !strings.Contains(text, "High priority lore.") || !strings.Contains(text, "Short.") {
		t.Fatalf("high/compressed entries missing:\n%s", text)
	}
	if strings.Contains(text, "Low priority lore.") {
		t.Fatalf("low-priority entry should be dropped:\n%s", text)
	}
	if len(dropped) != 1 || dropped[0] != "low" {
		t.Fatalf("dropped = %v, want [low]", dropped)
	}
}

// TestRenderTransientLimit pins the transient cap and ignore_budget rule.
func TestRenderTransientLimit(t *testing.T) {
	t.Parallel()
	entries := []lorebooks.Entry{
		{Home: lorebooks.HomeChat, ID: 1, Name: "kept", Priority: 1, Description: "Kept transient lore."},
		{Home: lorebooks.HomeChat, ID: 2, Name: "dropped", Priority: 5, Description: "Dropped transient lore."},
		{Home: lorebooks.HomeChat, ID: 3, Name: "pinned", Priority: 9,
			Description: "Pinned transient lore.", IgnoreBudget: true},
	}
	text, used, dropped := lorebooks.RenderTransientLimit(
		entries, func(s string) int { return len([]rune(s)) }, 100)
	if !strings.Contains(text, "Kept transient lore.") || !strings.Contains(text, "Pinned transient lore.") {
		t.Fatalf("kept/pinned entries missing:\n%s", text)
	}
	if strings.Contains(text, "Dropped transient lore.") {
		t.Fatalf("dropped entry should be absent:\n%s", text)
	}
	if len(dropped) != 1 || dropped[0] != "dropped" {
		t.Fatalf("dropped = %v, want [dropped]", dropped)
	}
	if used != len([]rune(text)) {
		t.Fatalf("used = %d, text runes = %d", used, len([]rune(text)))
	}
	if _, used, _ := lorebooks.RenderTransientLimit(entries, func(s string) int { return len([]rune(s)) }, -1); used == 0 {
		t.Fatal("uncapped render should report usage")
	}
}

// TestSpecCompressedRoundTrip pins the optional compressed fields.
func TestSpecCompressedRoundTrip(t *testing.T) {
	t.Parallel()
	spec := lorebooks.Spec{
		Description: "Original.", Compressed: "Short.", CompressedAt: 123,
		CompressedModel: "test-model",
	}
	entry, err := spec.Normalize("gate")
	if err != nil {
		t.Fatalf("Normalize: %v", err)
	}
	if entry.EffectiveText() != "Short." || entry.Description != "Original." {
		t.Fatalf("entry = %+v", entry)
	}
	got := entry.Spec()
	if got.Compressed != "Short." || got.CompressedAt != 123 || got.CompressedModel != "test-model" {
		t.Fatalf("spec = %+v", got)
	}
}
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

// TestNestedMatchSpec pins the canonical `match` block: window/keyword/
// score live under it, the score gate is honored, and Spec() round-trips
// the nested shape.
func TestNestedMatchSpec(t *testing.T) {
	t.Parallel()
	raw := `{
		"description": "refs",
		"turn_type": "any",
		"on_turn_count": 3,
		"scope": {"chat": false, "instructions": true},
		"match": {
			"match_turns": 7,
			"match_token_window": 999,
			"keyword": {"list": [" gate ", ""], "fuzzy": false},
			"score_match": {"enabled": false, "BM25": {"k": 2, "b": 0.1, "tk": 2}}
		}
	}`
	var spec lorebooks.Spec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	e, err := spec.Normalize("nested")
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if e.MatchTurns != 7 || e.MatchTokenWindow != 999 {
		t.Fatalf("match window = %d/%d", e.MatchTurns, e.MatchTokenWindow)
	}
	if len(e.Keywords) != 1 || e.Keywords[0] != "gate" || e.Fuzzy {
		t.Fatalf("keyword = %+v fuzzy=%v", e.Keywords, e.Fuzzy)
	}
	if e.BM25Enabled {
		t.Fatal("score_match.enabled=false ignored")
	}
	if e.BM25.K == nil || *e.BM25.K != 2 || e.BM25.TopK == nil || *e.BM25.TopK != 2 {
		t.Fatalf("bm25 knobs = %+v", e.BM25)
	}
	if e.Scope.Chat || !e.Scope.Instructions {
		t.Fatalf("scope = %+v", e.Scope)
	}

	out := e.Spec()
	if out.Match == nil || out.Match.Keyword == nil || out.Match.ScoreMatch == nil {
		t.Fatalf("Spec() lost the nested match: %+v", out)
	}
	encoded, err := json.Marshal(out)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var wire map[string]any
	if err := json.Unmarshal(encoded, &wire); err != nil {
		t.Fatalf("re-decode: %v", err)
	}
	if _, ok := wire["match"]; !ok {
		t.Fatalf("wire form missing match: %s", encoded)
	}
	if _, ok := wire["keyword"]; ok {
		t.Fatalf("wire form still carries a flat keyword: %s", encoded)
	}
	if _, ok := wire["match_turns"]; ok {
		t.Fatalf("wire form still carries a flat match_turns: %s", encoded)
	}
	e2, err := out.Normalize("nested")
	if err != nil {
		t.Fatalf("renormalize: %v", err)
	}
	if e2.MatchTurns != e.MatchTurns || e2.BM25Enabled != e.BM25Enabled || len(e2.Keywords) != 1 {
		t.Fatalf("round trip lost values: %+v", e2)
	}
}

// TestFlatMatcherKeysIgnored pins the CO-25 hard cut: matcher config lives
// only under `match`, so a stored pre-nested blob loses its flat trigger
// fields and falls back to the documented defaults instead of being read.
func TestFlatMatcherKeysIgnored(t *testing.T) {
	t.Parallel()
	raw := `{
		"description": "legacy",
		"match_turns": 9,
		"match_token_window": 5,
		"keyword": {"list": ["gate"], "fuzzy": false},
		"score_match": {"enabled": true, "k": 3, "b": 0.4, "tk": 7}
	}`
	var spec lorebooks.Spec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if spec.Match != nil {
		t.Fatalf("flat keys decoded into match: %+v", spec.Match)
	}
	e, err := spec.Normalize("legacy")
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if len(e.Keywords) != 0 || !e.Fuzzy {
		t.Fatalf("keyword block read from flat keys: keywords=%v fuzzy=%v", e.Keywords, e.Fuzzy)
	}
	if e.MatchTurns != lorebooks.DefaultMatchTurns || e.MatchTokenWindow != lorebooks.DefaultMatchTokenWindow {
		t.Fatalf("flat window read: %d/%d", e.MatchTurns, e.MatchTokenWindow)
	}
	if e.BM25.K != nil || e.BM25.TopK != nil {
		t.Fatalf("flat BM25 read: %+v", e.BM25)
	}
}

// TestMatchWindowOnlyForMatchers pins that the match window and scope
// text are only consulted when a keyword/score matcher runs; a turn-count
// always-on entry fires without any scannable text.
func TestMatchWindowOnlyForMatchers(t *testing.T) {
	t.Parallel()
	alwaysOn := mustEntry(t, "Always", lorebooks.Spec{
		Description: "world rule",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: nil}},
		OnTurnCount: ptrInt(1),
	})
	if !alwaysOn.Triggered(lorebooks.Context{}, "") {
		t.Fatal("always-on entry should fire without scannable text")
	}
	// Turn count is the only method here: turn 1 misses every-2.
	alwaysOn.TurnCount = 2
	if alwaysOn.Triggered(lorebooks.Context{Chat: []lorebooks.Turn{{ID: 1, Text: "x", Role: "user"}}, CurrentTurn: 1}, "") {
		t.Fatal("turn 1 should miss an every-2 cadence")
	}

	keyword := mustEntry(t, "Gate", lorebooks.Spec{
		Description: "sealed",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"gate"}}},
	})
	if keyword.Triggered(lorebooks.Context{}, "") {
		t.Fatal("keyword entry matched an empty scope")
	}
}

// TestScoreMatchEnabledGate pins that score_match.enabled=false removes
// the BM25 half while keyword matching still applies.
func TestScoreMatchEnabledGate(t *testing.T) {
	t.Parallel()
	turns := []lorebooks.Turn{{ID: 1, Text: "forest dark", Role: "user", Tokens: 5}}
	ctx := lorebooks.Context{Chat: turns, CurrentTurn: 1}
	spec := lorebooks.Spec{
		Description: "bm25 only",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"dark forest"}, Fuzzy: ptrBool(false)}},
	}
	entry := mustEntry(t, "Phrase", spec)
	if !entry.Triggered(ctx, "") {
		t.Fatal("BM25 should match reordered terms by default")
	}
	disabled := ptrBool(false)
	spec.Match.ScoreMatch = &lorebooks.ScoreSpec{Enabled: disabled}
	entry = mustEntry(t, "Phrase", spec)
	if entry.Triggered(ctx, "") {
		t.Fatal("score_match.enabled=false still ran BM25")
	}
}

// TestScoreMatchBM25AndVector pins the nested scorer config: BM25 knobs,
// the RRF vector settings (persisted, not evaluated yet), flat fallback,
// and validation.
func TestScoreMatchBM25AndVector(t *testing.T) {
	t.Parallel()
	raw := `{
		"description": "scored",
		"match": {
			"keyword": {"list": ["gate"]},
			"score_match": {
				"enabled": true,
				"BM25": {"k": 1.5, "b": 0.2, "tk": 6},
				"vector": {"st": 0.7, "tk": 8, "k": 60}
			}
		}
	}`
	var spec lorebooks.Spec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	e, err := spec.Normalize("scored")
	if err != nil {
		t.Fatalf("normalize: %v", err)
	}
	if e.BM25.K == nil || *e.BM25.K != 1.5 || e.BM25.TopK == nil || *e.BM25.TopK != 6 {
		t.Fatalf("bm25 = %+v", e.BM25)
	}
	if !e.BM25Enabled {
		t.Fatal("score_match.enabled=true ignored")
	}
	if e.Vector == nil || e.Vector.Similarity == nil || *e.Vector.Similarity != 0.7 ||
		e.Vector.K == nil || *e.Vector.K != 60 {
		t.Fatalf("vector = %+v", e.Vector)
	}

	out := e.Spec()
	if out.Match == nil || out.Match.ScoreMatch == nil || out.Match.ScoreMatch.BM25 == nil ||
		out.Match.ScoreMatch.Vector == nil {
		t.Fatalf("Spec() lost the scorer config: %+v", out)
	}
	encoded, err := json.Marshal(out)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var wire map[string]any
	if err := json.Unmarshal(encoded, &wire); err != nil {
		t.Fatalf("re-decode: %v", err)
	}
	score := wire["match"].(map[string]any)["score_match"].(map[string]any)
	if _, ok := score["BM25"]; !ok {
		t.Fatalf("wire score missing BM25: %s", encoded)
	}
	if _, ok := score["vector"]; !ok {
		t.Fatalf("wire score missing vector: %s", encoded)
	}
	if _, ok := score["k"]; ok {
		t.Fatalf("wire score still carries flat k: %s", encoded)
	}

	// A keyword list with no score block uses the keyword matcher only.
	keywordOnly := lorebooks.Spec{
		Description: "kw only",
		Match: &lorebooks.MatchSpec{
			Keyword: &lorebooks.Keyword{List: []string{"gate"}},
		},
	}
	ke, err := keywordOnly.Normalize("kw only")
	if err != nil {
		t.Fatalf("keyword normalize: %v", err)
	}
	if ke.BM25.K != nil || len(ke.Keywords) != 1 {
		t.Fatalf("keyword-only spec = %+v", ke)
	}

	for _, bad := range []*lorebooks.VectorSpec{
		{Similarity: ptrFloat(1.5)},
		{TopK: ptrInt(0)},
		{K: ptrInt(0)},
	} {
		badSpec := lorebooks.Spec{
			Description: "bad",
			Match: &lorebooks.MatchSpec{
				Keyword:    &lorebooks.Keyword{List: []string{"gate"}},
				ScoreMatch: &lorebooks.ScoreSpec{Vector: bad},
			},
		}
		if _, err := badSpec.Normalize("bad"); err == nil {
			t.Fatalf("invalid vector accepted: %+v", bad)
		}
	}
}

// TestProbabilityRollsOncePerPull pins that a reference is rolled at most once
// per pull. A keyword entry chosen in pass 0 must not cause a probability-only
// entry to be re-rolled in a later recursion pass (S-01).
func TestProbabilityRollsOncePerPull(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "you enter the cave", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	root := mustEntry(t, "cave", lorebooks.Spec{
		Description: "The cave holds a sealed gate.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"cave"}}},
	})
	root.ID = 1
	rumor, err := (lorebooks.Spec{Description: "A rumor surfaces.", Probability: ptrFloat(50)}).Normalize("rumor")
	if err != nil {
		t.Fatalf("normalize rumor: %v", err)
	}
	rumor.Home, rumor.ID = lorebooks.HomeChat, 2

	calls := 0
	fail := func() float64 { calls++; return 0.9 }
	matches := lorebooks.Evaluate([]lorebooks.Entry{root, rumor}, ctx, fail)
	if calls != 1 {
		t.Fatalf("probability rolls = %d, want exactly 1", calls)
	}
	if len(matches) != 1 || matches[0].Entry.Name != "cave" {
		t.Fatalf("matches = %+v, want only the keyword entry", matches)
	}
}

// TestProbabilityFailThenSuccessDoesNotTrigger pins the same rule when the
// entry also has keywords: a failed roll in pass 0 must not be re-rolled into a
// success by a recursion pass.
func TestProbabilityFailThenSuccessDoesNotTrigger(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "you enter the cave", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	root := mustEntry(t, "cave", lorebooks.Spec{
		Description: "The cave holds a sealed gate.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"cave"}}},
	})
	root.ID = 1
	rumor := mustEntry(t, "rumor", lorebooks.Spec{
		Description: "A rumor surfaces.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"absent phrase"}}},
		Probability: ptrFloat(50),
	})
	rumor.ID = 2

	calls := 0
	scripted := func() float64 {
		calls++
		if calls == 1 {
			return 0.9 // fails the 50% roll
		}
		return 0.0 // would succeed if rolled again
	}
	matches := lorebooks.Evaluate([]lorebooks.Entry{root, rumor}, ctx, scripted)
	if calls != 1 {
		t.Fatalf("probability rolls = %d, want exactly 1", calls)
	}
	for _, m := range matches {
		if m.Entry.Name == "rumor" {
			t.Fatalf("a re-rolled probability triggered: %+v", matches)
		}
	}
}

// TestTransientProbabilityRollsFirst pins the transient optimization: an entry
// already marked transient rolls before keyword matching, so a successful roll
// triggers it even though its keyword is absent.
func TestTransientProbabilityRollsFirst(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "nothing relevant", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	entry := mustEntry(t, "whisper", lorebooks.Spec{
		Description: "A whisper in the dark.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"absent phrase"}}},
		Probability: ptrFloat(80),
		Transient:   true,
	})
	entry.ID = 1
	calls := 0
	matches := lorebooks.Evaluate([]lorebooks.Entry{entry}, ctx, func() float64 { calls++; return 0.5 })
	if calls != 1 {
		t.Fatalf("rolls = %d, want 1", calls)
	}
	if len(matches) != 1 || matches[0].Placement != lorebooks.PlacementTransient {
		t.Fatalf("matches = %+v, want the transient hit", matches)
	}
}

// TestScoreMatchIsNotUsedInRecursion pins the cost decision: BM25 is a pass-0
// method. A recursion-only entry whose phrase is not a substring of the grown
// corpus must not fire through score matching.
func TestScoreMatchIsNotUsedInRecursion(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "the red scales and the dragon", Role: "user", Tokens: 7}},
		CurrentTurn: 1,
	}
	root := mustEntry(t, "scales", lorebooks.Spec{
		Description: "The cave holds the red and the dragon.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"scales"}}},
	})
	root.ID = 1
	// Level 0: substring "red dragon" is absent, BM25 sees both terms.
	level0 := mustEntry(t, "score-level0", lorebooks.Spec{
		Description: "A red wyrm.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"red dragon"}}},
		Scope:       lorebooks.ScopeSpec{Lorebooks: ptrBool(true)},
	})
	level0.ID = 2
	// Level 1: same phrase, but score matching is not a recursion method.
	level1 := mustEntry(t, "score-level1", lorebooks.Spec{
		Description: "A drake.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"red dragon"}}},
		Scope: lorebooks.ScopeSpec{
			Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1),
		},
	})
	level1.ID = 3

	matches := lorebooks.Evaluate([]lorebooks.Entry{root, level0, level1}, ctx, nil)
	seen := map[string]bool{}
	for _, m := range matches {
		seen[m.Entry.Name] = true
	}
	if !seen["score-level0"] {
		t.Fatalf("score matching should still work at level 0: %+v", matches)
	}
	if seen["score-level1"] {
		t.Fatalf("score matching must not run in a recursion pass: %+v", matches)
	}
}

// TestRecursionMaxZeroDisables pins that a zero depth means "no recursion" for
// that entry while an explicit 1 allows exactly one extra pass.
func TestRecursionMaxZeroDisables(t *testing.T) {
	t.Parallel()
	ctx := lorebooks.Context{
		Chat:        []lorebooks.Turn{{ID: 1, Text: "you enter the cave", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	root := mustEntry(t, "cave", lorebooks.Spec{
		Description: "A hidden sigil marks the wall.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"cave"}}},
	})
	root.ID = 1
	off := mustEntry(t, "sigil-off", lorebooks.Spec{
		Description: "The sigil stays dark.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"hidden sigil"}}},
		Scope: lorebooks.ScopeSpec{
			Lorebooks: ptrBool(true), RecursionMax: ptrInt(0),
		},
	})
	off.ID = 2
	on := mustEntry(t, "sigil-on", lorebooks.Spec{
		Description: "The sigil glows.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"hidden sigil"}}},
		Scope: lorebooks.ScopeSpec{
			Lorebooks: ptrBool(true), RecursionMax: ptrInt(1),
		},
	})
	on.ID = 3

	matches := lorebooks.Evaluate([]lorebooks.Entry{root, off, on}, ctx, nil)
	seen := map[string]bool{}
	for _, m := range matches {
		seen[m.Entry.Name] = true
	}
	if seen["sigil-off"] {
		t.Fatalf("recursion_max 0 must not recurse: %+v", matches)
	}
	if !seen["sigil-on"] {
		t.Fatalf("recursion_max 1 should allow one extra pass: %+v", matches)
	}
}

// TestRecursionValidation pins the invariants that make the model coherent:
// depth 0 is legal and round-trips, recursion_only cannot exceed the depth, and
// recursion_only needs keywords because recursion is keyword-driven.
func TestRecursionValidation(t *testing.T) {
	t.Parallel()
	zero, err := (lorebooks.Spec{
		Description: "A sigil.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"sigil"}}},
		Scope:       lorebooks.ScopeSpec{RecursionMax: ptrInt(0)},
	}).Normalize("zero")
	if err != nil {
		t.Fatalf("recursion_max 0 should be accepted: %v", err)
	}
	if zero.Scope.RecursionMax != 0 {
		t.Fatalf("recursion_max = %d, want 0", zero.Scope.RecursionMax)
	}
	if spec := zero.Spec(); spec.Scope.RecursionMax == nil || *spec.Scope.RecursionMax != 0 {
		t.Fatalf("explicit 0 must round-trip: %+v", spec.Scope)
	}

	_, err = (lorebooks.Spec{
		Description: "A sigil.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"sigil"}}},
		Scope:       lorebooks.ScopeSpec{RecursionOnly: ptrInt(2), RecursionMax: ptrInt(1)},
	}).Normalize("too-deep")
	if err == nil {
		t.Fatal("recursion_only above recursion_max must be rejected")
	}

	_, err = (lorebooks.Spec{
		Description: "A sigil.",
		Scope:       lorebooks.ScopeSpec{RecursionOnly: ptrInt(1)},
	}).Normalize("no-keywords")
	if err == nil {
		t.Fatal("recursion_only without keywords must be rejected")
	}

	_, err = (lorebooks.Spec{
		Description: "A sigil.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"sigil"}}},
		Probability: ptrFloat(50),
		Scope:       lorebooks.ScopeSpec{RecursionOnly: ptrInt(1)},
	}).Normalize("prob")
	if err == nil {
		t.Fatal("recursion_only with probability must be rejected (probability is pass 0)")
	}

	_, err = (lorebooks.Spec{
		Description: "A sigil.",
		Match:       &lorebooks.MatchSpec{Keyword: &lorebooks.Keyword{List: []string{"sigil"}}},
		OnTurnCount: ptrInt(2),
		Scope:       lorebooks.ScopeSpec{RecursionOnly: ptrInt(1)},
	}).Normalize("cadence")
	if err == nil {
		t.Fatal("recursion_only with on_turn_count must be rejected (cadence is pass 0)")
	}
	e := mustEntry(t, "validate", lorebooks.Spec{Description: "A sigil."})
	e.Scope.RecursionOnly = 1
	e.Keywords = nil
	if err := lorebooks.Validate(e); err == nil {
		t.Fatal("Validate must reject recursion_only without keywords")
	}
}
