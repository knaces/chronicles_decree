package lore_test

import (
	"encoding/json"
	"strings"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

func ptrBool(v bool) *bool        { return &v }
func ptrInt(v int) *int           { return &v }
func ptrFloat(v float64) *float64 { return &v }

func fixed(v float64) func() float64 { return func() float64 { return v } }

func mustEntry(t *testing.T, name string, spec lore.Spec) lore.Entry {
	t.Helper()
	e, err := lore.Normalize(name, spec)
	if err != nil {
		t.Fatalf("normalize %q: %v", name, err)
	}
	if e.Home == "" {
		e.Home = lore.HomeChat
	}
	return e
}

func placedEntry(t *testing.T, home, id, name string, spec lore.Spec) lore.Entry {
	t.Helper()
	e := mustEntry(t, name, spec)
	e.Home = home
	e.ID = id
	return e
}

func keywordSpec(description string, keywords ...string) lore.Spec {
	return lore.Spec{
		Description: description,
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: keywords}},
	}
}

func TestNormalizeDefaultsAndValidation(t *testing.T) {
	t.Parallel()
	e := mustEntry(t, "Gate", lore.Spec{Description: "The gate is sealed."})
	if !e.Enabled || e.Priority != lore.DefaultPriority ||
		e.MatchTurns != lore.DefaultMatchTurns ||
		e.MatchTokenWindow != lore.DefaultMatchTokenWindow ||
		e.TurnType != lore.TurnUser || e.Transient || e.IgnoreBudget || !e.Fuzzy ||
		!e.BM25Enabled || e.ProbabilitySet || e.Probability != 0 {
		t.Fatalf("defaults wrong: %+v", e)
	}
	if !e.Scope.Chat || !e.Scope.ActiveParty || e.Scope.Instructions || e.Scope.Lorebooks ||
		e.Scope.RecursionMax != lore.DefaultRecursionMax || e.Scope.RecursionOnly != 0 {
		t.Fatalf("scope defaults wrong: %+v", e.Scope)
	}
	if !e.Surfaces.Equal(promptscope.All()) {
		t.Fatalf("surfaces default = %v, want all", e.Surfaces)
	}

	bad := []struct {
		name string
		spec lore.Spec
	}{
		{"", lore.Spec{Description: "x"}},
		{"no-desc", lore.Spec{}},
		{"blank-desc", lore.Spec{Description: "   "}},
		{"prob-negative", lore.Spec{Description: "x", Probability: ptrFloat(-1)}},
		{"prob-high", lore.Spec{Description: "x", Probability: ptrFloat(101)}},
		{"turn-type", lore.Spec{Description: "x", TurnType: "npc"}},
		{"neg-turns", lore.Spec{Description: "x", Match: &lore.MatchSpec{MatchTurns: ptrInt(-1)}}},
		{"neg-tokens", lore.Spec{Description: "x", Match: &lore.MatchSpec{MatchTokenWindow: ptrInt(-1)}}},
		{"neg-cadence", lore.Spec{Description: "x", OnTurnCount: ptrInt(-1)}},
		{"neg-recmax", lore.Spec{Description: "x", Scope: lore.ScopeSpec{RecursionMax: ptrInt(-1)}}},
		{"neg-reconly", lore.Spec{Description: "x", Scope: lore.ScopeSpec{RecursionOnly: ptrInt(-1)}}},
		{"reconly-deep", lore.Spec{
			Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sigil"}}},
			Scope: lore.ScopeSpec{RecursionOnly: ptrInt(2), RecursionMax: ptrInt(1)},
		}},
		{"reconly-no-keywords", lore.Spec{Description: "x", Scope: lore.ScopeSpec{RecursionOnly: ptrInt(1)}}},
		{"reconly-prob", lore.Spec{
			Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sigil"}}},
			Probability: ptrFloat(50), Scope: lore.ScopeSpec{RecursionOnly: ptrInt(1)},
		}},
		{"reconly-prob-zero", lore.Spec{
			Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sigil"}}},
			Probability: ptrFloat(0), Scope: lore.ScopeSpec{RecursionOnly: ptrInt(1)},
		}},
		{"reconly-cadence", lore.Spec{
			Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sigil"}}},
			OnTurnCount: ptrInt(2), Scope: lore.ScopeSpec{RecursionOnly: ptrInt(1)},
		}},
		{"surfaces", lore.Spec{Description: "x", Surfaces: []string{"user", "narrator"}}},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			_, err := lore.Normalize(tc.name, tc.spec)
			if err == nil {
				t.Fatalf("spec %+v accepted", tc.spec)
			}
			if !apperr.Is(err, apperr.CodeValidation) {
				t.Fatalf("err = %v, want validation", err)
			}
		})
	}
	if err := lore.ValidateSpec(lore.Spec{}); err == nil {
		t.Fatal("ValidateSpec accepted empty description")
	}
	if err := lore.ValidateSpec(lore.Spec{Description: "valid"}); err != nil {
		t.Fatalf("ValidateSpec valid: %v", err)
	}

	probOnly := mustEntry(t, "prob-only", lore.Spec{Description: "x", Probability: ptrFloat(40)})
	if len(probOnly.Keywords) != 0 || probOnly.Probability != 40 || !probOnly.ProbabilitySet {
		t.Fatalf("probability-only entry = %+v", probOnly)
	}
	zero := mustEntry(t, "zero", lore.Spec{Description: "x", Probability: ptrFloat(0)})
	if !zero.ProbabilitySet || zero.Probability != 0 {
		t.Fatalf("explicit zero = %+v", zero)
	}
	recZero := mustEntry(t, "rec0", lore.Spec{
		Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sigil"}}},
		Scope: lore.ScopeSpec{RecursionMax: ptrInt(0)},
	})
	if recZero.Scope.RecursionMax != 0 {
		t.Fatalf("recursion_max 0 = %d", recZero.Scope.RecursionMax)
	}
	sub := mustEntry(t, "sub", lore.Spec{Description: "x", Surfaces: []string{"universe", " user ", "universe"}})
	if !sub.Surfaces.Equal(promptscope.Set{promptscope.User, promptscope.Universe}) {
		t.Fatalf("surfaces = %v", sub.Surfaces)
	}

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
	var spec lore.Spec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	nested := mustEntry(t, "nested", spec)
	if nested.MatchTurns != 7 || nested.MatchTokenWindow != 999 || nested.TurnCount != 3 ||
		nested.TurnType != lore.TurnAny || len(nested.Keywords) != 1 || nested.Keywords[0] != "gate" ||
		nested.Fuzzy || nested.BM25Enabled || nested.Scope.Chat || !nested.Scope.Instructions {
		t.Fatalf("nested normalize = %+v", nested)
	}
	if nested.BM25.K == nil || *nested.BM25.K != 2 || nested.BM25.TopK == nil || *nested.BM25.TopK != 2 {
		t.Fatalf("bm25 knobs = %+v", nested.BM25)
	}
}

func TestEnabledFalseAbsolute(t *testing.T) {
	t.Parallel()
	disabled := placedEntry(t, lore.HomeChat, "d", "disabled", lore.Spec{
		Enabled: ptrBool(false), Description: "x",
		OnTurnCount: ptrInt(1), Probability: ptrFloat(100),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	ctx := lore.Context{
		Chat: []lore.Turn{{Text: "gate", Role: "user"}}, CurrentTurn: 0,
	}
	calls := 0
	matches := lore.Evaluate([]lore.Entry{disabled}, ctx, func() float64 { calls++; return 0 })
	if len(matches) != 0 || calls != 0 {
		t.Fatalf("disabled entry evaluated: matches=%v rolls=%d", matches, calls)
	}
	surface := lore.EvaluateSurface([]lore.Entry{disabled}, promptscope.User, ctx, fixed(0))
	if len(surface) != 0 {
		t.Fatalf("disabled entry matched surface: %v", surface)
	}
}

func TestMethodOrderAndAlwaysOn(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{
		Chat:        []lore.Turn{{Text: "the gate opens", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	orEntry := placedEntry(t, lore.HomeChat, "or", "or", lore.Spec{
		Description: "x", OnTurnCount: ptrInt(2), TurnType: lore.TurnAny,
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	if got := lore.Evaluate([]lore.Entry{orEntry}, ctx, fixed(0)); len(got) != 1 {
		t.Fatalf("keyword should satisfy OR despite cadence miss: %v", got)
	}
	ctx.CurrentTurn = 2
	ctx.Chat = []lore.Turn{{Text: "nothing", Role: "user", Tokens: 5}}
	if got := lore.Evaluate([]lore.Entry{orEntry}, ctx, fixed(0)); len(got) != 1 || got[0].Placement != lore.PlacementBaked {
		t.Fatalf("cadence should satisfy OR despite keyword miss: %v", got)
	}

	alwaysOn := placedEntry(t, lore.HomeChat, "always", "always", lore.Spec{Description: "x"})
	if got := lore.Evaluate([]lore.Entry{alwaysOn}, lore.Context{}, fixed(0)); len(got) != 1 || got[0].Placement != lore.PlacementBaked {
		t.Fatalf("no-method entry should be always-on: %v", got)
	}

	zeroProb := placedEntry(t, lore.HomeChat, "zero", "zero", lore.Spec{
		Description: "x", Probability: ptrFloat(0),
	})
	calls := 0
	if got := lore.Evaluate([]lore.Entry{zeroProb}, lore.Context{}, func() float64 { calls++; return 0 }); len(got) != 0 || calls != 0 {
		t.Fatalf("explicit probability 0 fired or rolled: %v calls=%d", got, calls)
	}

	// A keyword hit wins over probability and never rolls.
	kwProb := placedEntry(t, lore.HomeChat, "kp", "kp", lore.Spec{
		Description: "x", Probability: ptrFloat(1), TurnType: lore.TurnAny,
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	ctx = lore.Context{Chat: []lore.Turn{{Text: "the gate opens", Role: "user", Tokens: 5}}}
	calls = 0
	got := lore.Evaluate([]lore.Entry{kwProb}, ctx, func() float64 { calls++; return 0.99 })
	if len(got) != 1 || got[0].Placement != lore.PlacementBaked || calls != 0 {
		t.Fatalf("keyword+probability should place baked without rolling: %v calls=%d", got, calls)
	}

	// On a keyword miss the probability method is consulted last.
	ctx.Chat = []lore.Turn{{Text: "nothing relevant", Role: "user", Tokens: 5}}
	calls = 0
	got = lore.Evaluate([]lore.Entry{kwProb}, ctx, func() float64 { calls++; return 0.0 })
	if len(got) != 1 || got[0].Placement != lore.PlacementTransient || calls != 1 {
		t.Fatalf("keyword miss should fall to probability: %v calls=%d", got, calls)
	}
	// A failed probability roll must not fall through to always-on.
	calls = 0
	if got := lore.Evaluate([]lore.Entry{kwProb}, ctx, func() float64 { calls++; return 0.99 }); len(got) != 0 || calls != 1 {
		t.Fatalf("failed probability roll fell through: %v calls=%d", got, calls)
	}

	// Cadence hit comes before probability: no roll.
	cadProb := placedEntry(t, lore.HomeChat, "cp", "cp", lore.Spec{
		Description: "x", OnTurnCount: ptrInt(2), Probability: ptrFloat(100),
	})
	calls = 0
	ctx.CurrentTurn = 4
	got = lore.Evaluate([]lore.Entry{cadProb}, ctx, func() float64 { calls++; return 0 })
	if len(got) != 1 || got[0].Placement != lore.PlacementBaked || calls != 0 {
		t.Fatalf("cadence+probability should not roll on cadence hit: %v calls=%d", got, calls)
	}
}

func TestProbabilityRules(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{
		Chat:        []lore.Turn{{Text: "you enter the cave", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}

	// A recursion pass must not re-roll a probability entry (or roll it twice).
	root := placedEntry(t, lore.HomeChat, "1", "cave", lore.Spec{
		Description: "The cave holds a sealed gate.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"cave"}}},
	})
	rumor := placedEntry(t, lore.HomeChat, "2", "rumor", lore.Spec{
		Description: "A rumor surfaces.", Probability: ptrFloat(50),
	})
	child := placedEntry(t, lore.HomeChat, "3", "child", lore.Spec{
		Description: "The gate answers.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sealed gate"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1)},
	})
	calls := 0
	fail := func() float64 { calls++; return 0.9 }
	matches := lore.Evaluate([]lore.Entry{root, rumor, child}, ctx, fail)
	if calls != 1 {
		t.Fatalf("probability rolls = %d, want exactly 1", calls)
	}
	seen := map[string]bool{}
	for _, m := range matches {
		seen[m.Entry.Name] = true
	}
	if !seen["cave"] || !seen["child"] || seen["rumor"] {
		t.Fatalf("matches = %v", matches)
	}

	// Failed roll then a scripted success still rolls only once.
	calls = 0
	scripted := func() float64 {
		calls++
		if calls == 1 {
			return 0.9
		}
		return 0.0
	}
	matches = lore.Evaluate([]lore.Entry{root, rumor}, ctx, scripted)
	if calls != 1 {
		t.Fatalf("scripted rolls = %d, want 1", calls)
	}
	for _, m := range matches {
		if m.Entry.Name == "rumor" {
			t.Fatalf("rerolled probability triggered: %v", matches)
		}
	}

	// Transient entries roll probability first and stay transient.
	transient := placedEntry(t, lore.HomeChat, "t", "whisper", lore.Spec{
		Description: "A whisper in the dark.", Transient: ptrBool(true), Probability: ptrFloat(80),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"absent phrase"}}},
	})
	calls = 0
	noMatchCtx := lore.Context{
		Chat: []lore.Turn{{Text: "nothing relevant", Role: "user", Tokens: 5}}, CurrentTurn: 1,
	}
	got := lore.Evaluate([]lore.Entry{transient}, noMatchCtx, func() float64 { calls++; return 0.5 })
	if calls != 1 || len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("transient probability hit = %v calls=%d", got, calls)
	}

	// A failed transient roll falls through to keyword matching.
	transientKw := placedEntry(t, lore.HomeChat, "tk", "transient-keyword", lore.Spec{
		Description: "x", Transient: ptrBool(true), Probability: ptrFloat(50),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	kwCtx := lore.Context{Chat: []lore.Turn{{Text: "the gate stands", Role: "user", Tokens: 5}}}
	calls = 0
	got = lore.Evaluate([]lore.Entry{transientKw}, kwCtx, func() float64 { calls++; return 0.9 })
	if calls != 1 || len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("failed transient roll should fall through to keyword: %v calls=%d", got, calls)
	}
	// Failed transient roll with no keyword/score match stays out.
	calls = 0
	if got := lore.Evaluate([]lore.Entry{transientKw}, noMatchCtx, func() float64 { calls++; return 0.9 }); len(got) != 0 || calls != 1 {
		t.Fatalf("failed transient roll without fallback fired: %v calls=%d", got, calls)
	}

	// Failed transient roll falls through to the BM25 score fallback.
	transientScore := placedEntry(t, lore.HomeChat, "ts", "transient-score", lore.Spec{
		Description: "x", Transient: ptrBool(true), Probability: ptrFloat(50),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"dark forest"}, Fuzzy: ptrBool(false)}},
	})
	scoreCtx := lore.Context{Chat: []lore.Turn{{Text: "forest dark", Role: "user", Tokens: 5}}}
	calls = 0
	got = lore.Evaluate([]lore.Entry{transientScore}, scoreCtx, func() float64 { calls++; return 0.9 })
	if calls != 1 || len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("failed transient roll should fall through to score: %v calls=%d", got, calls)
	}

	// Explicit probability 0 on a transient entry disables only probability;
	// keyword matching still fires and no roll happens.
	transientZero := placedEntry(t, lore.HomeChat, "tz", "transient-zero", lore.Spec{
		Description: "x", Transient: ptrBool(true), Probability: ptrFloat(0),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	calls = 0
	got = lore.Evaluate([]lore.Entry{transientZero}, kwCtx, func() float64 { calls++; return 0 })
	if calls != 0 || len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("transient prob 0 keyword = %v calls=%d", got, calls)
	}
	if got := lore.Evaluate([]lore.Entry{transientZero}, noMatchCtx, fixed(0)); len(got) != 0 {
		t.Fatalf("transient prob 0 without keyword fired: %v", got)
	}

	// A probability-only hit is transient and is never duplicated.
	probOnly := placedEntry(t, lore.HomeChat, "p", "prob-only", lore.Spec{
		Description: "A rumor surfaces.", Probability: ptrFloat(50),
	})
	got = lore.Evaluate([]lore.Entry{probOnly}, noMatchCtx, fixed(0.4))
	if len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("probability-only match = %v", got)
	}
}

func TestCadenceAndUniverseTurnIndex(t *testing.T) {
	t.Parallel()
	every := func(n int) lore.Entry {
		return placedEntry(t, lore.HomeChat, "c", "cadence", lore.Spec{
			Description: "x", OnTurnCount: ptrInt(n),
		})
	}
	fired := func(e lore.Entry, turn int) bool {
		return len(lore.Evaluate([]lore.Entry{e}, lore.Context{CurrentTurn: turn}, fixed(0))) == 1
	}
	two := every(2)
	wantTwo := []bool{true, false, true, false, true, false}
	for turn, want := range wantTwo {
		if got := fired(two, turn); got != want {
			t.Fatalf("turn count 2 at turn %d = %v, want %v", turn, got, want)
		}
	}
	if !fired(every(1), 0) || !fired(every(1), 3) {
		t.Fatal("turn count 1 should fire every turn")
	}
	three := every(3)
	if !fired(three, 0) || fired(three, 1) || fired(three, 2) || !fired(three, 3) {
		t.Fatal("turn count 3 should fire at 0 and 3")
	}

	memberParty := "1"
	greeting := lore.Turn{ID: "g", Role: "assistant", Origin: "greeting"}
	user := lore.Turn{ID: "u", Role: "user"}
	universe := lore.Turn{ID: "a", Role: "assistant", Member: "", Origin: "normal"}
	universeZero := lore.Turn{ID: "z", Role: "assistant", Member: "0", Origin: "normal"}
	party := lore.Turn{ID: "p", Role: "assistant", Member: memberParty, Origin: "party"}
	if got := lore.UniverseTurnIndex(nil); got != 0 {
		t.Fatalf("empty index = %d", got)
	}
	if got := lore.UniverseTurnIndex([]lore.Turn{greeting}); got != 0 {
		t.Fatalf("greeting index = %d", got)
	}
	if got := lore.UniverseTurnIndex([]lore.Turn{greeting, user, universe}); got != 1 {
		t.Fatalf("second universe index = %d", got)
	}
	if got := lore.UniverseTurnIndex([]lore.Turn{greeting, user, universeZero, party, universe, user}); got != 2 {
		t.Fatalf("third universe index = %d", got)
	}
}

func TestScopeScanningAndTurnFiltering(t *testing.T) {
	t.Parallel()
	party := "1"
	turns := []lore.Turn{
		{Text: "user gate", Role: "user", Tokens: 5},
		{Text: "universe gate", Role: "assistant", Member: "", Tokens: 5},
		{Text: "party gate", Role: "assistant", Member: party, Origin: "party", Tokens: 5},
		{Text: "zero gate", Role: "assistant", Member: "0", Tokens: 5},
	}
	matches := func(e lore.Entry, ctx lore.Context) bool {
		return len(lore.Evaluate([]lore.Entry{e}, ctx, fixed(0))) == 1
	}
	userEntry := placedEntry(t, lore.HomeChat, "u", "user", lore.Spec{
		Description: "x", TurnType: lore.TurnUser,
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	if !matches(userEntry, lore.Context{Chat: turns}) {
		t.Fatal("user turn should match")
	}
	if matches(userEntry, lore.Context{Chat: turns[1:2]}) {
		t.Fatal("user filter matched a universe row")
	}
	universeEntry := userEntry
	universeEntry.TurnType = lore.TurnUniverse
	if matches(universeEntry, lore.Context{Chat: turns[:1]}) {
		t.Fatal("universe filter matched a user row")
	}
	if matches(universeEntry, lore.Context{Chat: turns[2:3]}) {
		t.Fatal("universe filter matched a party row")
	}
	if !matches(universeEntry, lore.Context{Chat: turns[1:2]}) ||
		!matches(universeEntry, lore.Context{Chat: turns[3:4]}) {
		t.Fatal("universe filter should match main assistant rows")
	}
	anyEntry := userEntry
	anyEntry.TurnType = lore.TurnAny
	if !matches(anyEntry, lore.Context{Chat: turns[2:3]}) {
		t.Fatal("any filter should match party rows")
	}

	// Match window: at least matchTurns and at least matchTokenWindow tokens.
	windowTurns := []lore.Turn{
		{Text: "ancient gate", Role: "user", Tokens: 5},
		{Text: "filler", Role: "user", Tokens: 5},
		{Text: "newest", Role: "user", Tokens: 100},
	}
	windowEntry := placedEntry(t, lore.HomeChat, "w", "window", lore.Spec{
		Description: "x", TurnType: lore.TurnAny,
		Match: &lore.MatchSpec{
			MatchTurns: ptrInt(1), MatchTokenWindow: ptrInt(50),
			Keyword: &lore.Keyword{List: []string{"ancient gate"}},
		},
	})
	if matches(windowEntry, lore.Context{Chat: windowTurns}) {
		t.Fatal("window of 1 turn / 50 tokens should not walk back")
	}
	windowEntry.MatchTokenWindow = 200
	if !matches(windowEntry, lore.Context{Chat: windowTurns}) {
		t.Fatal("window should walk back while token count is under target")
	}
	// Token fallback: Tokens <= 0 counts runes.
	runeTurns := []lore.Turn{
		{Text: "dragon", Role: "user", Tokens: 0},
		{Text: strings.Repeat("x", 10), Role: "user", Tokens: 0},
	}
	runeEntry := placedEntry(t, lore.HomeChat, "r", "rune", lore.Spec{
		Description: "x", TurnType: lore.TurnAny,
		Match: &lore.MatchSpec{
			MatchTurns: ptrInt(1), MatchTokenWindow: ptrInt(100),
			Keyword: &lore.Keyword{List: []string{"dragon"}},
		},
	})
	if !matches(runeEntry, lore.Context{Chat: runeTurns}) {
		t.Fatal("token window should fall back to rune count")
	}

	instructionsEntry := placedEntry(t, lore.HomeChat, "i", "instructions", lore.Spec{
		Description: "x", Scope: lore.ScopeSpec{
			Chat: ptrBool(false), ActiveParty: ptrBool(false), Instructions: ptrBool(true),
		},
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"hidden lore"}}},
	})
	if !matches(instructionsEntry, lore.Context{Instructions: "the hidden lore"}) {
		t.Fatal("instructions scope should scan Context.Instructions")
	}
	defaultScope := placedEntry(t, lore.HomeChat, "d", "default", lore.Spec{
		Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"hidden lore"}}},
	})
	if matches(defaultScope, lore.Context{Instructions: "the hidden lore"}) {
		t.Fatal("instructions scope defaults off")
	}

	partyScope := placedEntry(t, lore.HomeChat, "p", "partyscope", lore.Spec{
		Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"ally bea"}}},
	})
	if !matches(partyScope, lore.Context{ActiveParty: "ally bea"}) {
		t.Fatal("active_party scope should scan Context.ActiveParty")
	}
	noParty := partyScope
	noParty.Scope.ActiveParty = false
	noParty.Scope.Chat = false
	if matches(noParty, lore.Context{ActiveParty: "ally bea"}) {
		t.Fatal("active_party=false should skip party text")
	}

	loreEntry := placedEntry(t, lore.HomeChat, "l", "lore", lore.Spec{
		Description: "x", Scope: lore.ScopeSpec{
			Chat: ptrBool(false), ActiveParty: ptrBool(false), Lorebooks: ptrBool(true),
		},
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"corpus phrase"}}},
	})
	if !matches(loreEntry, lore.Context{LoreCorpus: "the corpus phrase"}) {
		t.Fatal("lorebooks scope should scan Context.LoreCorpus")
	}
	loreEntry.Scope.Lorebooks = false
	if matches(loreEntry, lore.Context{LoreCorpus: "the corpus phrase"}) {
		t.Fatal("lorebooks=false should skip corpus")
	}
}

func TestKeywordFuzzyAndScoreFallback(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{Chat: []lore.Turn{{Text: "The Northern Gate is sealed.", Role: "user", Tokens: 10}}}
	gate := placedEntry(t, lore.HomeChat, "g", "gate", keywordSpec("sealed", "northern gate"))
	if len(lore.Evaluate([]lore.Entry{gate}, ctx, fixed(0))) != 1 {
		t.Fatal("keyword should match case-insensitively")
	}
	gate.Keywords = []string{"southern"}
	if len(lore.Evaluate([]lore.Entry{gate}, ctx, fixed(0))) != 0 {
		t.Fatal("missing keyword matched")
	}
	gate.Keywords = []string{"northen"}
	gate.Fuzzy = true
	if len(lore.Evaluate([]lore.Entry{gate}, ctx, fixed(0))) != 1 {
		t.Fatal("fuzzy keyword should tolerate a typo")
	}
	gate.Fuzzy = false
	if len(lore.Evaluate([]lore.Entry{gate}, ctx, fixed(0))) != 0 {
		t.Fatal("fuzzy=false must be exact")
	}

	// Score fallback on keyword miss in pass 0.
	scoreCtx := lore.Context{Chat: []lore.Turn{{Text: "forest dark", Role: "user", Tokens: 5}}}
	scored := placedEntry(t, lore.HomeChat, "s", "score", lore.Spec{
		Description: "bm25 only",
		Match: &lore.MatchSpec{
			Keyword: &lore.Keyword{List: []string{"dark forest"}, Fuzzy: ptrBool(false)},
		},
	})
	if len(lore.Evaluate([]lore.Entry{scored}, scoreCtx, fixed(0))) != 1 {
		t.Fatal("BM25 should match reordered terms by default")
	}
	disabled := placedEntry(t, lore.HomeChat, "sd", "score-off", lore.Spec{
		Description: "bm25 off",
		Match: &lore.MatchSpec{
			Keyword:    &lore.Keyword{List: []string{"dark forest"}, Fuzzy: ptrBool(false)},
			ScoreMatch: &lore.ScoreSpec{Enabled: ptrBool(false)},
		},
	})
	if len(lore.Evaluate([]lore.Entry{disabled}, scoreCtx, fixed(0))) != 0 {
		t.Fatal("score_match.enabled=false still ran BM25")
	}

	// A phrase needs all its meaningful terms: one shared word or a shared stop
	// word never fires it, and a missing stop word never blocks it.
	phrase := placedEntry(t, lore.HomeChat, "sp", "phrase", lore.Spec{
		Description: "x",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"King of Ashes"}}},
	})
	for text, want := range map[string]bool{
		"a cup of tea":                   false,
		"the king sleeps":                false,
		"of ashes and dust":              false,
		"from ashes a new king rises":    true,
		"they crowned the king of ashes": true,
	} {
		turn := lore.Context{Chat: []lore.Turn{{Text: text, Role: "user", Tokens: 5}}}
		if got := len(lore.Evaluate([]lore.Entry{phrase}, turn, fixed(0))) == 1; got != want {
			t.Fatalf("phrase match on %q = %v, want %v", text, got, want)
		}
	}

	// An entry with no keywords never scans or scores.
	noKeywords := placedEntry(t, lore.HomeChat, "n", "no-keywords", lore.Spec{
		Description: "x", OnTurnCount: ptrInt(2),
		Match: &lore.MatchSpec{ScoreMatch: &lore.ScoreSpec{Enabled: ptrBool(true)}},
	})
	ctx2 := lore.Context{
		Chat:        []lore.Turn{{Text: "dark forest", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	if len(lore.Evaluate([]lore.Entry{noKeywords}, ctx2, fixed(0))) != 0 {
		t.Fatal("entry without keywords scored or fired on a cadence miss")
	}
	alwaysOn := placedEntry(t, lore.HomeChat, "a", "always", lore.Spec{Description: "x"})
	if len(lore.Evaluate([]lore.Entry{alwaysOn}, lore.Context{}, fixed(0))) != 1 {
		t.Fatal("entry with no method should be always-on without scanning")
	}
}

func TestRecursion(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{
		Chat: []lore.Turn{{Text: "you enter the cave", Role: "user", Tokens: 5}}, CurrentTurn: 1,
	}
	root := placedEntry(t, lore.HomeChat, "1", "cave", keywordSpec("The cave holds a sealed gate.", "cave"))
	child := placedEntry(t, lore.HomeChat, "2", "gate", lore.Spec{
		Description: "The gate answers to the old oath.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"sealed gate"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1)},
	})
	seen := map[string]bool{}
	for _, m := range lore.Evaluate([]lore.Entry{root, child}, ctx, nil) {
		seen[m.Entry.Name] = true
	}
	if !seen["cave"] || !seen["gate"] {
		t.Fatalf("recursive chain missing: %v", seen)
	}

	// Multi-pass chain, recursion_only depth, and max depth bound.
	deepRoot := placedEntry(t, lore.HomeChat, "10", "deep-root", keywordSpec("the hidden vault", "cave"))
	mid := placedEntry(t, lore.HomeChat, "11", "mid", lore.Spec{
		Description: "the deeper rune",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"hidden"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(2)},
	})
	leaf := placedEntry(t, lore.HomeChat, "12", "leaf", lore.Spec{
		Description: "final secret",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"deeper"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(2), RecursionMax: ptrInt(2)},
	})
	tooDeep := placedEntry(t, lore.HomeChat, "13", "too-deep", lore.Spec{
		Description: "bounded out",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"deeper"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1)},
	})
	seen = map[string]bool{}
	for _, m := range lore.Evaluate([]lore.Entry{deepRoot, mid, leaf, tooDeep}, ctx, nil) {
		seen[m.Entry.Name] = true
	}
	if !seen["deep-root"] || !seen["mid"] || !seen["leaf"] {
		t.Fatalf("multi-pass recursive chain missing: %v", seen)
	}
	if seen["too-deep"] {
		t.Fatalf("recursion_max 1 entry fired in pass 2: %v", seen)
	}

	// recursion_max 0 disables recursion for that entry.
	maxZeroRoot := placedEntry(t, lore.HomeChat, "20", "zero-root", keywordSpec("a hidden sigil marks the wall.", "cave"))
	off := placedEntry(t, lore.HomeChat, "21", "sigil-off", lore.Spec{
		Description: "The sigil stays dark.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"hidden sigil"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionMax: ptrInt(0)},
	})
	on := placedEntry(t, lore.HomeChat, "22", "sigil-on", lore.Spec{
		Description: "The sigil glows.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"hidden sigil"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionMax: ptrInt(1)},
	})
	seen = map[string]bool{}
	for _, m := range lore.Evaluate([]lore.Entry{maxZeroRoot, off, on}, ctx, nil) {
		seen[m.Entry.Name] = true
	}
	if seen["sigil-off"] || !seen["sigil-on"] {
		t.Fatalf("recursion_max 0/1 = %v", seen)
	}

	// Score matching is pass 0 only; recursion_only entries re-test keywords only.
	scoreCtx := lore.Context{
		Chat: []lore.Turn{{Text: "the red scales and the dragon", Role: "user", Tokens: 7}}, CurrentTurn: 1,
	}
	scales := placedEntry(t, lore.HomeChat, "30", "scales", keywordSpec("The cave holds the red and the dragon.", "scales"))
	level0 := placedEntry(t, lore.HomeChat, "31", "score-level0", lore.Spec{
		Description: "A red wyrm.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"red dragon"}}},
		Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true)},
	})
	level1 := placedEntry(t, lore.HomeChat, "32", "score-level1", lore.Spec{
		Description: "A drake.",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"red dragon"}}},
		Scope: lore.ScopeSpec{
			Lorebooks: ptrBool(true), RecursionOnly: ptrInt(1), RecursionMax: ptrInt(1),
		},
	})
	seen = map[string]bool{}
	for _, m := range lore.Evaluate([]lore.Entry{scales, level0, level1}, scoreCtx, nil) {
		seen[m.Entry.Name] = true
	}
	if !seen["score-level0"] {
		t.Fatalf("score fallback should work in pass 0: %v", seen)
	}
	if seen["score-level1"] {
		t.Fatalf("score fallback ran in a recursion pass: %v", seen)
	}
}

func TestSurfacesIndependent(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{
		Chat: []lore.Turn{{Text: "the gate opens", Role: "user", Tokens: 5}}, CurrentTurn: 1,
	}
	userOnly := placedEntry(t, lore.HomeChat, "u", "user-only", lore.Spec{
		Description: "u", Surfaces: []string{"user"},
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	partyOnly := placedEntry(t, lore.HomeChat, "p", "party-only", lore.Spec{
		Description: "p", Surfaces: []string{"party"},
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	userParty := placedEntry(t, lore.HomeChat, "up", "user-party", lore.Spec{
		Description: "up", Surfaces: []string{"user", "party"},
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	all := placedEntry(t, lore.HomeChat, "all", "all", lore.Spec{
		Description: "all",
		Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"gate"}}},
	})
	probUser := placedEntry(t, lore.HomeChat, "pu", "prob-user", lore.Spec{
		Description: "pu", Probability: ptrFloat(50), Surfaces: []string{"user"},
	})
	probParty := placedEntry(t, lore.HomeChat, "pp", "prob-party", lore.Spec{
		Description: "pp", Probability: ptrFloat(50), Surfaces: []string{"party"},
	})
	entries := []lore.Entry{userOnly, partyOnly, userParty, all, probUser, probParty}

	names := func(matches []lore.Match) map[string]bool {
		out := map[string]bool{}
		for _, m := range matches {
			out[m.Entry.Name] = true
		}
		return out
	}
	userMatches := lore.EvaluateSurface(entries, promptscope.User, ctx, fixed(0.4))
	un := names(userMatches)
	if !un["user-only"] || !un["user-party"] || !un["all"] || !un["prob-user"] ||
		un["party-only"] || un["prob-party"] {
		t.Fatalf("user surface matches = %v", un)
	}
	partyMatches := lore.EvaluateSurface(entries, promptscope.Party, ctx, fixed(0.6))
	pn := names(partyMatches)
	if !pn["party-only"] || !pn["user-party"] || !pn["all"] || pn["user-only"] || pn["prob-user"] || pn["prob-party"] {
		t.Fatalf("party surface matches = %v", pn)
	}
	partyHit := names(lore.EvaluateSurface(entries, promptscope.Party, ctx, fixed(0.4)))
	if !partyHit["prob-party"] {
		t.Fatalf("party probability did not roll independently: %v", partyHit)
	}
	universeMatches := names(lore.EvaluateSurface(entries, promptscope.Universe, ctx, fixed(0.4)))
	if len(universeMatches) != 1 || !universeMatches["all"] {
		t.Fatalf("universe surface matches = %v", universeMatches)
	}

	// Each call rolls its own probability with its own rand; no shared state.
	uCalls, pCalls := 0, 0
	lore.EvaluateSurface(entries, promptscope.User, ctx, func() float64 { uCalls++; return 0.4 })
	lore.EvaluateSurface(entries, promptscope.Party, ctx, func() float64 { pCalls++; return 0.6 })
	if uCalls != 1 || pCalls != 1 {
		t.Fatalf("per-surface rolls = user:%d party:%d, want 1 each", uCalls, pCalls)
	}
}

func TestRendering(t *testing.T) {
	t.Parallel()
	if got := lore.Tag(lore.HomeChat, "12"); got != "[G1,R12]" {
		t.Fatalf("chat tag = %q", got)
	}
	if got := lore.Tag(lore.HomeUniverse, "abc"); got != "[G2,Rabc]" {
		t.Fatalf("universe tag = %q", got)
	}
	if got := (lore.Entry{Home: lore.HomeUser, ID: "7"}).Tag(); got != "[G4,R7]" {
		t.Fatalf("entry tag = %q", got)
	}

	entries := []lore.Entry{
		{Home: lore.HomeUniverse, ID: "1", Priority: 1000, Description: "Universe lore"},
		{Home: lore.HomeChat, ID: "4", Priority: 1000, Description: "Chat lore C"},
		{Home: lore.HomeChat, ID: "3", Priority: 1000, Description: "Chat lore A"},
		{Home: lore.HomeChat, ID: "2", Priority: 5, Description: "Chat lore high"},
		{Home: lore.HomeCharacter, ID: "9", Priority: 1000, Name: "scar", Character: "Mira", Description: "Char lore"},
	}
	got := lore.RenderBaked(entries)
	want := "# References\n\n## G1\n\n[G1,R2]\nChat lore high\n\n[G1,R3]\nChat lore A\n\n[G1,R4]\nChat lore C\n\n## G2\n\n[G2,R1]\nUniverse lore\n\n## G5\n\n[G5,R9]\nMira / scar:\nChar lore"
	if got != want {
		t.Fatalf("RenderBaked:\n%s\nwant:\n%s", got, want)
	}
	if lore.RenderBaked(nil) != "" || lore.RenderTransient(nil) != "" {
		t.Fatal("empty render should be empty")
	}

	transient := []lore.Entry{
		{Home: lore.HomeChat, ID: "b", Priority: 2, Description: "B"},
		{Home: lore.HomeChat, ID: "z", Priority: 1, Description: "Z"},
		{Home: lore.HomeChat, ID: "a", Priority: 2, Description: "A"},
	}
	got = lore.RenderTransient(transient)
	want = "# Dynamic references\n\n[G1,Rz]\nZ\n\n[G1,Ra]\nA\n\n[G1,Rb]\nB"
	if got != want {
		t.Fatalf("RenderTransient:\n%s\nwant:\n%s", got, want)
	}

	e := lore.Entry{Home: lore.HomeChat, ID: "9", Description: " The gate is sealed. "}
	if got := lore.RenderEntryText(e); got != "The gate is sealed." {
		t.Fatalf("RenderEntryText = %q", got)
	}
	if got := lore.RenderAppend(lore.AppendItem{Entry: e}); got != "[G1,R9]\nThe gate is sealed." {
		t.Fatalf("RenderAppend = %q", got)
	}
	if got := lore.RenderAppend(lore.AppendItem{Entry: e, Updated: true}); got != "[G1,R9]\n(Updated) The gate is sealed." {
		t.Fatalf("RenderAppend updated = %q", got)
	}
	if got := lore.RenderAppendEntry(e); got != "[G1,R9]\nThe gate is sealed." {
		t.Fatalf("RenderAppendEntry = %q", got)
	}
	if got := lore.RenderUpdate(e); got != "[G1,R9]\n(Updated) The gate is sealed." {
		t.Fatalf("RenderUpdate = %q", got)
	}

	// Effective text renders compressed, while trigger matching uses original.
	compressed := placedEntry(t, lore.HomeChat, "c", "compressed", lore.Spec{
		Description: "The original gate.", Compressed: "Short.",
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"original"}}},
	})
	if got := lore.RenderEntryText(compressed); got != "Short." {
		t.Fatalf("compressed render = %q", got)
	}
	if len(lore.Evaluate([]lore.Entry{compressed}, lore.Context{Chat: []lore.Turn{{Text: "the original text", Role: "user"}}}, fixed(0))) != 1 {
		t.Fatal("trigger matching should use original description")
	}
	if len(lore.Evaluate([]lore.Entry{compressed}, lore.Context{Chat: []lore.Turn{{Text: "Short.", Role: "user"}}}, fixed(0))) != 0 {
		t.Fatal("trigger matching should not use compressed text")
	}

	// {{self}} expansion homes.
	universe := lore.Entry{Home: lore.HomeUniverse, ID: "u", Name: "world", Self: "Eldoria",
		Description: "Welcome to {{self}}."}
	if got := lore.RenderEntryText(universe); got != "Welcome to Eldoria." {
		t.Fatalf("universe self = %q", got)
	}
	character := lore.Entry{Home: lore.HomeCharacter, ID: "c", Name: "scar", Character: "Mira", Self: "Mira",
		Description: "{{self}}'s old scar."}
	if got := lore.RenderEntryText(character); got != "Mira / scar:\nMira's old scar." {
		t.Fatalf("character self/prefix = %q", got)
	}
	chatSelf := lore.Entry{Home: lore.HomeChat, ID: "1", Self: "World", Description: "{{self}} is sealed."}
	if got := lore.RenderEntryText(chatSelf); got != "{{self}} is sealed." {
		t.Fatalf("chat self literal = %q", got)
	}
	userSelf := lore.Entry{Home: lore.HomeUser, ID: "2", Self: "World", Description: "{{self}} is sealed."}
	if got := lore.RenderEntryText(userSelf); got != "{{self}} is sealed." {
		t.Fatalf("user self literal = %q", got)
	}
	noSelf := lore.Entry{Home: lore.HomeUniverse, ID: "3", Description: "{{self}} is sealed."}
	if got := lore.RenderEntryText(noSelf); got != "{{self}} is sealed." {
		t.Fatalf("missing self literal = %q", got)
	}

	// Character prefix uses the entry's Name.
	prefix := lore.Entry{Home: lore.HomeCharacter, ID: "5", Name: "notes", Character: "Mira", Description: "Alert."}
	if got := lore.RenderEntryText(prefix); got != "Mira / notes:\nAlert." {
		t.Fatalf("character prefix = %q", got)
	}
}

func TestDedupeTags(t *testing.T) {
	t.Parallel()
	a := lore.Entry{Home: lore.HomeChat, ID: "1", Name: "first"}
	aDup := lore.Entry{Home: lore.HomeChat, ID: "1", Name: "dup"}
	b := lore.Entry{Home: lore.HomeChat, ID: "2", Name: "second"}
	if got := lore.UniqueByTag([]lore.Entry{a, aDup, b}, nil); len(got) != 2 || got[0].Name != "first" || got[1].Name != "second" {
		t.Fatalf("UniqueByTag = %+v", got)
	}
	seen := map[string]bool{}
	if got := lore.UniqueByTag([]lore.Entry{a, b}, seen); len(got) != 2 {
		t.Fatalf("UniqueByTag first = %+v", got)
	}
	if got := lore.UniqueByTag([]lore.Entry{aDup, b}, seen); len(got) != 0 {
		t.Fatalf("UniqueByTag shared seen = %+v", got)
	}
	lists := lore.Dedupe([]lore.Entry{a, b}, []lore.Entry{aDup}, []lore.Entry{b, a, b})
	if len(lists) != 3 || len(lists[0]) != 2 || len(lists[1]) != 0 || len(lists[2]) != 0 {
		t.Fatalf("Dedupe = %+v", lists)
	}
	aliases := lore.DedupeTags([]lore.Entry{b}, []lore.Entry{a, b})
	if len(aliases[0]) != 1 || len(aliases[1]) != 1 || aliases[1][0].Name != "first" {
		t.Fatalf("DedupeTags = %+v", aliases)
	}
}

func TestLoreBudgetFor(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name    string
		mcw     int
		tokens  int
		percent int
		want    int
	}{
		{"round down", 48001, 0, 10, 4800},
		{"round up", 48005, 0, 10, 4801},
		{"token side smaller", 48000, 2048, 10, 2048},
		{"percent side smaller", 16000, 4000, 10, 1600},
		{"tokens clamped", 48000, 999999, 0, 64000},
		{"percent clamped", 48000, 0, 200, 38400},
		{"both zero uncapped", 48000, 0, 0, 0},
		{"negative uncapped", 48000, -5, -5, 0},
		{"negative token ignored", 48000, -5, 10, 4800},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := lore.LoreBudgetFor(tc.mcw, tc.tokens, tc.percent); got != tc.want {
				t.Fatalf("LoreBudgetFor(%d,%d,%d) = %d, want %d", tc.mcw, tc.tokens, tc.percent, got, tc.want)
			}
		})
	}
	for _, tc := range []struct {
		tokens, percent int
		want            bool
	}{
		{0, 0, true}, {-1, -1, true}, {1, 0, false}, {0, 1, false}, {999999, 0, false},
	} {
		if got := lore.IsUncapped(tc.tokens, tc.percent); got != tc.want {
			t.Fatalf("IsUncapped(%d,%d) = %v, want %v", tc.tokens, tc.percent, got, tc.want)
		}
	}
}

func sizedSpec(name, id string, priority, size int, transient, ignore bool) lore.Entry {
	return lore.Entry{
		Home:         lore.HomeChat,
		ID:           id,
		Name:         name,
		Enabled:      true,
		Priority:     priority,
		Description:  strings.Repeat("x", size),
		Transient:    transient,
		IgnoreBudget: ignore,
		Surfaces:     promptscope.All(),
	}
}

func runes(s string) int { return len([]rune(s)) }

func TestSelectSoftSplitAndLeftover(t *testing.T) {
	t.Parallel()
	// Ceiling 400 (1000 * 40%), soft baked share 200 (transient_percent 50).
	cfg := lore.BudgetConfig{MCW: 1000, Percent: 40, TransientPercent: 50}

	// Baked entry larger than its share (cost 329) is skipped initially;
	// a transient entry then takes room so the leftover cannot fit it.
	big := sizedSpec("Big", "b", 1000, 300, false, false)
	smallTransient := sizedSpec("Tiny", "t", 1000, 60, true, false)
	sel := lore.Select(lore.SelectionInput{
		Budget: cfg, Baked: []lore.Entry{big}, Transient: []lore.Entry{smallTransient},
	})
	if sel.Ceiling != 400 || len(sel.Baked) != 0 || len(sel.Transient) != 1 {
		t.Fatalf("soft split selection = %+v", sel)
	}
	if len(sel.Dropped) != 1 || sel.Dropped[0] != "Big" {
		t.Fatalf("dropped = %v", sel.Dropped)
	}
	if len(sel.Warnings) == 0 || !strings.Contains(sel.Warnings[0], "lore trimmed to fit") ||
		!strings.Contains(sel.Warnings[0], "Big") {
		t.Fatalf("warnings = %v", sel.Warnings)
	}
	if sel.TransientTokens != runes(lore.RenderTransient(sel.Transient)) || sel.TransientTokens == 0 {
		t.Fatalf("transient tokens = %d", sel.TransientTokens)
	}
	if sel.BakedTokens != 0 {
		t.Fatalf("baked tokens = %d", sel.BakedTokens)
	}
	if sel.LB != sel.TransientTokens || sel.LB > sel.Ceiling {
		t.Fatalf("LB = %d, ceiling = %d", sel.LB, sel.Ceiling)
	}

	// Leftover returns to baked: A misses the 200 share (249) while B fits
	// (129); with room left, the leftover reconsiders and adds A (total 359).
	bakedA := sizedSpec("A", "a", 1000, 220, false, false)
	bakedB := sizedSpec("B", "b", 1000, 100, false, false)
	sel = lore.Select(lore.SelectionInput{Budget: cfg, Baked: []lore.Entry{bakedA, bakedB}})
	if len(sel.Baked) != 2 || sel.Baked[0].Name != "A" || sel.Baked[1].Name != "B" {
		t.Fatalf("leftover baked = %+v", sel.Baked)
	}
	if len(sel.Dropped) != 0 {
		t.Fatalf("dropped = %v", sel.Dropped)
	}
	if sel.BakedTokens != runes(lore.RenderBaked(sel.Baked)) || sel.BakedTokens > sel.Ceiling {
		t.Fatalf("baked tokens = %d, ceiling = %d", sel.BakedTokens, sel.Ceiling)
	}

	// Transient steals unused static share: baked uses 129, transient cap is
	// 871, so transient entries fit beyond their 400 soft share.
	cfg2 := lore.BudgetConfig{MCW: 4000, Percent: 25, TransientPercent: 40}
	bakedSmall := sizedSpec("Small", "s", 1000, 100, false, false)
	transientEntries := []lore.Entry{
		sizedSpec("T1", "t1", 1000, 250, true, false),
		sizedSpec("T2", "t2", 1000, 250, true, false),
		sizedSpec("T3", "t3", 1000, 250, true, false),
	}
	sel = lore.Select(lore.SelectionInput{
		Budget: cfg2, Baked: []lore.Entry{bakedSmall}, Transient: transientEntries,
	})
	if len(sel.Transient) != 3 || sel.TransientTokens <= 400 {
		t.Fatalf("transient did not steal unused static share: %+v", sel)
	}
	if sel.BakedTokens+sel.TransientTokens != sel.LB || sel.LB > sel.Ceiling {
		t.Fatalf("shared cap broken: LB=%d ceiling=%d baked=%d transient=%d",
			sel.LB, sel.Ceiling, sel.BakedTokens, sel.TransientTokens)
	}
	if sel.LB >= sel.Ceiling {
		t.Fatalf("expected underuse, LB=%d ceiling=%d", sel.LB, sel.Ceiling)
	}
}

func TestSelectSharedPoolAndAppendPriority(t *testing.T) {
	t.Parallel()
	// Shared pool: transient yields to appends when tight.
	cfg := lore.BudgetConfig{MCW: 4000, Percent: 25, TransientPercent: 40, AppendPercent: 50}
	transientHuge := sizedSpec("T", "t", 1000, 800, true, false)
	appendGlad := sizedSpec("Act", "a", 1000, 280, false, false)
	sel := lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Transient: []lore.Entry{transientHuge},
		Appends:   []lore.AppendItem{{Entry: appendGlad}},
	})
	if len(sel.Appends) != 1 || sel.Appends[0].Entry.Name != "Act" {
		t.Fatalf("append should win tight shared pool: %+v", sel)
	}
	if len(sel.Transient) != 0 || len(sel.Dropped) != 1 || sel.Dropped[0] != "T" {
		t.Fatalf("transient should yield: %+v", sel)
	}
	if sel.AppendTokens != runes(lore.RenderAppend(sel.Appends[0])) {
		t.Fatalf("append tokens = %d", sel.AppendTokens)
	}
	if sel.LB > sel.Ceiling {
		t.Fatalf("shared cap exceeded: LB=%d ceiling=%d", sel.LB, sel.Ceiling)
	}

	// Append cap and ordering: ignore first, then priority ascending; Updated
	// always appends even over cap; over-cap regular appends deferred.
	cfg = lore.BudgetConfig{MCW: 4000, Percent: 25, TransientPercent: 40, AppendPercent: 10}
	ignoreItem := lore.AppendItem{Entry: sizedSpec("Ignore", "i", 5000, 150, false, true)}
	high := lore.AppendItem{Entry: sizedSpec("High", "h", 10, 50, false, false)}
	low := lore.AppendItem{Entry: sizedSpec("Low", "l", 1000, 50, false, false)}
	updated := lore.AppendItem{Entry: sizedSpec("Updated", "u", 1000, 500, false, false), Updated: true}
	later := lore.AppendItem{Entry: sizedSpec("Later", "z", 2000, 10, false, false)}
	sel = lore.Select(lore.SelectionInput{
		Budget: cfg,
		// Sorted input order is intentionally scrambled.
		Appends: []lore.AppendItem{later, updated, low, ignoreItem, high},
	})
	var names []string
	for _, item := range sel.Appends {
		names = append(names, item.Entry.Name)
	}
	if got, want := strings.Join(names, ","), "Ignore,High,Updated"; got != want {
		t.Fatalf("append order = %q, want %q", got, want)
	}
	if len(sel.Deferred) != 2 || sel.Deferred[0].Name != "Low" || sel.Deferred[1].Name != "Later" {
		t.Fatalf("deferred = %+v", sel.Deferred)
	}
	if len(sel.Warnings) == 0 {
		t.Fatal("missing deferral warning")
	}
	foundDeferred := false
	for _, w := range sel.Warnings {
		if strings.Contains(w, "deferred") && strings.Contains(w, "Low") && strings.Contains(w, "Later") {
			foundDeferred = true
		}
	}
	if !foundDeferred {
		t.Fatalf("warnings = %v", sel.Warnings)
	}
	if sel.AppendTokens != sel.LB || sel.AppendTokens == 0 {
		t.Fatalf("append tokens = %d LB = %d", sel.AppendTokens, sel.LB)
	}
}

func TestSelectUncappedOverageAndIgnoreBudget(t *testing.T) {
	t.Parallel()
	// Uncapped ceiling: append percent applies to MCW; baked/transient never trim.
	cfg := lore.BudgetConfig{MCW: 4000, Tokens: 0, Percent: 0, AppendPercent: 10}
	bigBaked := sizedSpec("Baked", "b", 1000, 5000, false, false)
	bigTransient := sizedSpec("Trans", "t", 1000, 3000, true, false)
	fitsAppend := lore.AppendItem{Entry: sizedSpec("Fits", "f", 10, 100, false, false)}
	overAppend := lore.AppendItem{Entry: sizedSpec("Over", "o", 20, 500, false, false)}
	sel := lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Baked:     []lore.Entry{bigBaked},
		Transient: []lore.Entry{bigTransient},
		Appends:   []lore.AppendItem{overAppend, fitsAppend},
	})
	if sel.Ceiling != 0 || !lore.IsUncapped(0, 0) {
		t.Fatalf("uncapped ceiling = %d", sel.Ceiling)
	}
	if len(sel.Baked) != 1 || len(sel.Transient) != 1 {
		t.Fatalf("uncapped trimmed entries: %+v", sel)
	}
	if len(sel.Appends) != 1 || sel.Appends[0].Entry.Name != "Fits" {
		t.Fatalf("uncapped append cap = %+v", sel.Appends)
	}
	if len(sel.Deferred) != 1 || sel.Deferred[0].Name != "Over" {
		t.Fatalf("uncapped deferred = %+v", sel.Deferred)
	}
	if sel.Overage {
		t.Fatal("uncapped selection should not report overage")
	}

	// Overage mode: all baked/transient kept; only configured append sides
	// limit regular appends; Updated always appends; excess is actual LB.
	cfg = lore.BudgetConfig{MCW: 1000, Percent: 40, TransientPercent: 50, AppendPercent: 10, AllowOverage: true}
	overBaked := sizedSpec("BigBaked", "b", 1000, 500, false, false)
	overTransient := sizedSpec("BigTrans", "t", 1000, 300, true, false)
	appendA := lore.AppendItem{Entry: sizedSpec("A1", "a1", 1, 30, false, false)}
	appendB := lore.AppendItem{Entry: sizedSpec("A2", "a2", 2, 100, false, false)}
	appendU := lore.AppendItem{Entry: sizedSpec("U1", "u1", 3, 500, false, false), Updated: true}
	sel = lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Baked:     []lore.Entry{overBaked},
		Transient: []lore.Entry{overTransient},
		Appends:   []lore.AppendItem{appendA, appendB, appendU},
	})
	if len(sel.Baked) != 1 || len(sel.Transient) != 1 {
		t.Fatalf("overage trimmed baked/transient: %+v", sel)
	}
	if len(sel.Appends) != 2 || sel.Appends[0].Entry.Name != "A1" || sel.Appends[1].Entry.Name != "U1" {
		t.Fatalf("overage appends = %+v", sel.Appends)
	}
	if len(sel.Deferred) != 1 || sel.Deferred[0].Name != "A2" {
		t.Fatalf("overage deferred = %+v", sel.Deferred)
	}
	if !sel.Overage || sel.LB <= sel.Ceiling {
		t.Fatalf("overage flags: Overage=%v LB=%d ceiling=%d", sel.Overage, sel.LB, sel.Ceiling)
	}
	foundOver := false
	for _, w := range sel.Warnings {
		if strings.Contains(w, "over budget") {
			foundOver = true
		}
	}
	if !foundOver {
		t.Fatalf("missing over-budget warning: %v", sel.Warnings)
	}

	// ignore_budget is exempt from ceiling and MCW (scroll owns the MCW bound).
	cfg = lore.BudgetConfig{MCW: 1000, Percent: 40, TransientPercent: 50}
	ignoreBaked := sizedSpec("Pinned", "p", 1000, 2000, false, true)
	regularBaked := sizedSpec("Regular", "r", 1000, 100, false, false)
	sel = lore.Select(lore.SelectionInput{Budget: cfg, Baked: []lore.Entry{ignoreBaked, regularBaked}})
	if len(sel.Baked) != 2 {
		t.Fatalf("ignore_budget entry or regular entry dropped: %+v", sel)
	}
	if len(sel.Dropped) != 0 {
		t.Fatalf("ignore budget dropped = %v", sel.Dropped)
	}
	if sel.LB <= sel.Ceiling || sel.LB <= cfg.MCW {
		t.Fatalf("ignore_budget should be counted above ceiling/MCW: LB=%d", sel.LB)
	}
	foundOver = false
	for _, w := range sel.Warnings {
		if strings.Contains(w, "over budget") {
			foundOver = true
		}
	}
	if !foundOver {
		t.Fatalf("missing over-budget warning for ignore_budget: %v", sel.Warnings)
	}
	if sel.Overage {
		t.Fatal("ignore_budget alone must not report allow_overage Overage")
	}
}

func TestSelectTokenAccountingAndUnderuse(t *testing.T) {
	t.Parallel()
	cfg := lore.BudgetConfig{MCW: 4000, Percent: 25, TransientPercent: 40, AppendPercent: 10}
	baked := sizedSpec("Baked", "b", 1000, 50, false, false)
	transient := sizedSpec("Transient", "t", 1000, 50, true, false)
	appendItem := lore.AppendItem{Entry: sizedSpec("Append", "a", 1000, 50, false, false)}
	sel := lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Baked:     []lore.Entry{baked},
		Transient: []lore.Entry{transient},
		Appends:   []lore.AppendItem{appendItem},
	})
	if sel.Ceiling != 1000 {
		t.Fatalf("ceiling = %d", sel.Ceiling)
	}
	if sel.BakedTokens != runes(lore.RenderBaked(sel.Baked)) ||
		sel.BakedTokens < len(lore.BakedHeader) {
		t.Fatalf("baked tokens = %d render = %d", sel.BakedTokens, runes(lore.RenderBaked(sel.Baked)))
	}
	if sel.TransientTokens != runes(lore.RenderTransient(sel.Transient)) ||
		sel.TransientTokens < len(lore.TransientHeader) {
		t.Fatalf("transient tokens = %d render = %d", sel.TransientTokens, runes(lore.RenderTransient(sel.Transient)))
	}
	if sel.AppendTokens != runes(lore.RenderAppend(sel.Appends[0])) {
		t.Fatalf("append tokens = %d", sel.AppendTokens)
	}
	if sel.LB != sel.BakedTokens+sel.TransientTokens+sel.AppendTokens {
		t.Fatalf("LB = %d, parts = %d+%d+%d", sel.LB, sel.BakedTokens, sel.TransientTokens, sel.AppendTokens)
	}
	if sel.LB >= sel.Ceiling {
		t.Fatalf("underuse should not be charged: LB=%d ceiling=%d", sel.LB, sel.Ceiling)
	}
	if len(sel.Warnings) != 0 || len(sel.Dropped) != 0 || len(sel.Deferred) != 0 || sel.Overage {
		t.Fatalf("unexpected warning/drop/deferred/overage: %+v", sel)
	}

	// TransientPercent 0 gives baked its full soft share; transient only gets
	// leftover when baked underuses it.
	cfg = lore.BudgetConfig{MCW: 1000, Percent: 40, TransientPercent: 0}
	bakedSmall := sizedSpec("Baked", "b", 1000, 100, false, false)
	transientFit := sizedSpec("Transient", "t", 1000, 200, true, false)
	sel = lore.Select(lore.SelectionInput{Budget: cfg, Baked: []lore.Entry{bakedSmall}, Transient: []lore.Entry{transientFit}})
	if len(sel.Baked) != 1 || len(sel.Transient) != 1 || sel.LB > sel.Ceiling {
		t.Fatalf("transient_percent 0 selection = %+v", sel)
	}
}

func TestMalformedStoredEntrySkipped(t *testing.T) {
	t.Parallel()
	specs := []lore.Spec{
		{}, // malformed: missing description
		keywordSpec("the gate opens", "gate"),
		{Description: "bad probability", Probability: ptrFloat(150)},
	}
	var valid []lore.Entry
	skipped := 0
	for i, spec := range specs {
		e, err := lore.Normalize("entry", spec)
		if err != nil {
			skipped++
			continue
		}
		e.Home = lore.HomeChat
		e.ID = string(rune('a' + i))
		valid = append(valid, e)
	}
	if skipped != 2 || len(valid) != 1 {
		t.Fatalf("skipped=%d valid=%d", skipped, len(valid))
	}
	ctx := lore.Context{Chat: []lore.Turn{{Text: "the gate opens", Role: "user"}}}
	matches := lore.Evaluate(valid, ctx, fixed(0))
	if len(matches) != 1 || matches[0].Entry.Name != "entry" {
		t.Fatalf("valid entry did not evaluate: %v", matches)
	}
}
