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
	if _, err := (lorebooks.Spec{Keyword: &lorebooks.Keyword{}}).Normalize("no-desc"); err == nil {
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
	// Conditions are OR'd: a keyword match triggers even when the
	// turn-count cadence misses.
	orGate := mustEntry(t, "OrGate", lorebooks.Spec{
		Description: "x", Keyword: &lorebooks.Keyword{List: []string{"gate"}},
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
		Description: "x", Keyword: &lorebooks.Keyword{List: []string{"portal"}},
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
		mustEntry(t, "always", lorebooks.Spec{Description: "A", Keyword: &lorebooks.Keyword{}, OnTurnCount: ptrInt(1)}),
		mustEntry(t, "kw", lorebooks.Spec{Description: "B", Keyword: &lorebooks.Keyword{List: []string{"gate"}}}),
		mustEntry(t, "transient", lorebooks.Spec{Description: "C", Transient: true, Keyword: &lorebooks.Keyword{List: []string{"gate"}}}),
		// Probability-only: no keyword condition, roll decides.
		mustEntry(t, "maybe", lorebooks.Spec{Description: "D", Probability: ptrFloat(50), Keyword: &lorebooks.Keyword{}}),
		// Keyword + probability: the keyword path wins and no roll runs,
		// so a terrible probability does not suppress a keyword match.
		mustEntry(t, "kw-prob", lorebooks.Spec{Description: "E", Probability: ptrFloat(1), Keyword: &lorebooks.Keyword{List: []string{"gate"}}}),
		// No configured method: always-on (the deliberate default).
		mustEntry(t, "blank", lorebooks.Spec{Description: "F", Keyword: &lorebooks.Keyword{}}),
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
		Keyword:     &lorebooks.Keyword{List: []string{"cave"}},
	})
	root.ID = 1
	child := mustEntry(t, "gate", lorebooks.Spec{
		Description: "The gate answers to the old oath.",
		Keyword:     &lorebooks.Keyword{List: []string{"sealed gate"}},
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
			"score_match": {"enabled": false, "k": 2, "b": 0.1, "tk": 2}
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

// TestMatchWindowOnlyForMatchers pins that the match window and scope
// text are only consulted when a keyword/score matcher runs; a turn-count
// always-on entry fires without any scannable text.
func TestMatchWindowOnlyForMatchers(t *testing.T) {
	t.Parallel()
	alwaysOn := mustEntry(t, "Always", lorebooks.Spec{
		Description: "world rule",
		Keyword:     &lorebooks.Keyword{List: nil},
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
		Keyword:     &lorebooks.Keyword{List: []string{"gate"}},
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
		Keyword:     &lorebooks.Keyword{List: []string{"dark forest"}, Fuzzy: ptrBool(false)},
	}
	entry := mustEntry(t, "Phrase", spec)
	if !entry.Triggered(ctx, "") {
		t.Fatal("BM25 should match reordered terms by default")
	}
	disabled := ptrBool(false)
	spec.Match = &lorebooks.MatchSpec{
		Keyword:    spec.Keyword,
		ScoreMatch: &lorebooks.ScoreSpec{Enabled: disabled},
	}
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

	// Flat knobs from older cards remain readable.
	flat := lorebooks.Spec{
		Description: "flat",
		Keyword:     &lorebooks.Keyword{List: []string{"gate"}},
		Match: &lorebooks.MatchSpec{
			ScoreMatch: &lorebooks.ScoreSpec{K: ptrFloat(2)},
		},
	}
	fe, err := flat.Normalize("flat")
	if err != nil {
		t.Fatalf("flat normalize: %v", err)
	}
	if fe.BM25.K == nil || *fe.BM25.K != 2 || !fe.BM25Enabled {
		t.Fatalf("flat fallback = %+v enabled=%v", fe.BM25, fe.BM25Enabled)
	}

	for _, bad := range []*lorebooks.VectorSpec{
		{Similarity: ptrFloat(1.5)},
		{TopK: ptrInt(0)},
		{K: ptrInt(0)},
	} {
		badSpec := lorebooks.Spec{
			Description: "bad",
			Keyword:     &lorebooks.Keyword{List: []string{"gate"}},
			Match: &lorebooks.MatchSpec{
				ScoreMatch: &lorebooks.ScoreSpec{Vector: bad},
			},
		}
		if _, err := badSpec.Normalize("bad"); err == nil {
			t.Fatalf("invalid vector accepted: %+v", bad)
		}
	}
}
