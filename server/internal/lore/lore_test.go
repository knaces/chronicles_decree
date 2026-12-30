package lore_test

import (
	"encoding/json"
	"slices"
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
		e.TurnType != lore.TurnAny || e.Transient || e.IgnoreBudget || !e.Fuzzy ||
		e.WordOrder != lore.WordsAnyOrder || e.ProbabilitySet || e.Probability != 0 {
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
			"keyword": {"list": [" gate ", ""], "fuzzy": false, "word_order": "in_order"}
		}
	}`
	var spec lore.Spec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	nested := mustEntry(t, "nested", spec)
	if nested.MatchTurns != 7 || nested.MatchTokenWindow != 999 || nested.TurnCount != 3 ||
		nested.TurnType != lore.TurnAny || len(nested.Keywords) != 1 || nested.Keywords[0] != "gate" ||
		nested.Fuzzy || nested.WordOrder != lore.WordsInOrder || nested.Scope.Chat || !nested.Scope.Instructions {
		t.Fatalf("nested normalize = %+v", nested)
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
		t.Fatalf("an entry that names no trigger should join every turn: %v", got)
	}
	if alwaysOn.TurnCount != 1 {
		t.Fatalf("cadence = %d, want 1", alwaysOn.TurnCount)
	}
	off := placedEntry(t, lore.HomeChat, "off", "off", lore.Spec{Description: "x", OnTurnCount: ptrInt(0)})
	if got := lore.Evaluate([]lore.Entry{off}, lore.Context{}, fixed(0)); len(got) != 0 {
		t.Fatalf("every trigger is off, but it joined: %v", got)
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

	// Failed transient roll falls through to the words in any order.
	transientScore := placedEntry(t, lore.HomeChat, "ts", "transient-score", lore.Spec{
		Description: "x", Transient: ptrBool(true), Probability: ptrFloat(50),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"dark forest"}, Fuzzy: ptrBool(false)}},
	})
	scoreCtx := lore.Context{Chat: []lore.Turn{{Text: "forest dark", Role: "user", Tokens: 5}}}
	calls = 0
	got = lore.Evaluate([]lore.Entry{transientScore}, scoreCtx, func() float64 { calls++; return 0.9 })
	if calls != 1 || len(got) != 1 || got[0].Placement != lore.PlacementTransient {
		t.Fatalf("failed transient roll should fall through to the words: %v calls=%d", got, calls)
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

// The universe's reaction to the party is part of the turn it follows, so
// cadence and cooldowns run at the same pace with and without reactions.
func TestReactionsAreNoTurnsOfTheirOwn(t *testing.T) {
	t.Parallel()
	user := lore.Turn{Role: "user"}
	main := lore.Turn{Role: "assistant"}
	member := lore.Turn{Role: "assistant", Member: "1", Origin: "party"}
	world := lore.Turn{Role: "assistant", Origin: "universe"}
	greeting := lore.Turn{Role: "assistant", Origin: "greeting"}
	for _, tc := range []struct {
		name string
		chat []lore.Turn
		want int
	}{
		{"reaction", []lore.Turn{greeting, user, main, member, world, user, main, member, world, user}, 3},
		{"one reaction for each member", []lore.Turn{user, main, member, member, world, world, user}, 1},
		{"free-form party", []lore.Turn{greeting, user, member, world, member, world, member}, 3},
	} {
		if got := lore.UniverseReplyCount(tc.chat); got != tc.want {
			t.Errorf("%s: %d turns, want %d", tc.name, got, tc.want)
		}
	}

	// Fired on the first turn, it rests for the two after it.
	moon := placedEntry(t, lore.HomeChat, "m", "moon", lore.Spec{Description: "x", Transient: ptrBool(true), Cooldown: ptrInt(2), Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"moon"}}}})
	turn := []lore.Turn{{Role: "user", Text: "moon"}, main, member, world}
	chat := slices.Concat(turn, turn, []lore.Turn{{Role: "user", Text: "moon"}})
	fires := func() bool {
		ctx := lore.Context{Chat: chat, ReplyCount: lore.UniverseReplyCount(chat), LastPlaced: map[string]int{moon.CooldownKey(): 0}}
		return len(lore.Evaluate([]lore.Entry{moon}, ctx, fixed(0))) == 1
	}
	if fires() {
		t.Error("fired while it should rest")
	}
	if chat = slices.Concat(turn, chat); !fires() {
		t.Error("rests for too long")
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

	// An entry with no keywords never scans.
	noKeywords := placedEntry(t, lore.HomeChat, "n", "no-keywords", lore.Spec{
		Description: "x", OnTurnCount: ptrInt(2),
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{WordOrder: lore.WordsAnyOrder}},
	})
	ctx2 := lore.Context{
		Chat:        []lore.Turn{{Text: "dark forest", Role: "user", Tokens: 5}},
		CurrentTurn: 1,
	}
	if len(lore.Evaluate([]lore.Entry{noKeywords}, ctx2, fixed(0))) != 0 {
		t.Fatal("entry without keywords fired on a cadence miss")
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

// "Other lore entries" is the text of entries that joined this turn, and only
// that: not one that is off or stayed out, and never the entry's own.
func TestLoreScanReadsOnlyJoinedEntries(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{Chat: []lore.Turn{{Text: "you enter the cave", Role: "user", Tokens: 5}}, CurrentTurn: 1}
	entry := func(id, name, text string, steps int, keywords ...string) lore.Entry {
		return placedEntry(t, lore.HomeChat, id, name, lore.Spec{
			Description: text,
			Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: keywords, Fuzzy: ptrBool(false)}},
			Scope:       lore.ScopeSpec{Lorebooks: ptrBool(true), RecursionMax: &steps},
		})
	}
	cave := entry("1", "cave", "The cave hides a gate.", 1, "cave")
	off := cave
	off.Enabled = false
	unscanned := entry("2", "gate", "The gate needs an oath.", 1, "gate")
	unscanned.Scope.Lorebooks = false
	for _, tc := range []struct {
		name    string
		entries []lore.Entry
		want    string
	}{
		{"one joined entry brings in the next", []lore.Entry{cave, entry("2", "gate", "The gate needs an oath.", 1, "gate")}, "cave,gate"},
		{"a chain goes as far as the steps allow", []lore.Entry{
			cave, entry("2", "gate", "The gate needs an oath.", 1, "gate"),
			entry("3", "oath", "The oath is old.", 2, "oath"), entry("4", "short", "Too far.", 1, "oath"),
		}, "cave,gate,oath"},
		{"a switched-off entry brings in nothing", []lore.Entry{off, entry("2", "gate", "The gate needs an oath.", 1, "gate")}, ""},
		{"an entry that stayed out brings in nothing", []lore.Entry{
			entry("1", "tower", "The tower has a gate.", 1, "tower"), entry("2", "gate", "The gate needs an oath.", 1, "gate"),
		}, ""},
		{"an entry does not find itself", []lore.Entry{entry("1", "gate", "The gate is sealed.", 1, "gate")}, ""},
		{"two that name each other stay out", []lore.Entry{
			entry("1", "sun", "The sun follows the moon.", 3, "moon"), entry("2", "moon", "The moon follows the sun.", 3, "sun"),
		}, ""},
		{"two that name each other join once when one is named in chat", []lore.Entry{
			entry("1", "cave", "The cave is below the lake.", 3, "cave", "lake"), entry("2", "lake", "The lake feeds the cave.", 3, "lake"),
		}, "cave,lake"},
		{"no steps", []lore.Entry{cave, entry("2", "gate", "The gate needs an oath.", 0, "gate")}, "cave"},
		{"not set to look at entries", []lore.Entry{cave, unscanned}, "cave"},
	} {
		var names []string
		for _, m := range lore.Evaluate(tc.entries, ctx, nil) {
			names = append(names, m.Entry.Name)
		}
		if got := strings.Join(names, ","); got != tc.want {
			t.Errorf("%s: joined %q, want %q", tc.name, got, tc.want)
		}
	}
}

// An entry that joins only through others needs its keyword in one of them; the
// chat, the instructions, and the party do not count, even beside a joined entry.
func TestOnlyThroughOthers(t *testing.T) {
	t.Parallel()
	ctx := lore.Context{
		Chat:         []lore.Turn{{Text: "you enter the cave with an oath", Role: "user", Tokens: 5}},
		Instructions: "keep the oath", ActiveParty: "Mira of the oath", CurrentTurn: 1,
	}
	oath := func(step int, scope lore.ScopeSpec) lore.Entry {
		scope.RecursionOnly, scope.RecursionMax = &step, &step
		return placedEntry(t, lore.HomeChat, "9", "oath", lore.Spec{
			Description: "The oath is old.", Scope: scope,
			Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"oath"}}},
		})
	}
	everything := lore.ScopeSpec{Instructions: ptrBool(true), Lorebooks: ptrBool(true)}
	plain := placedEntry(t, lore.HomeChat, "1", "cave", keywordSpec("The cave is dark.", "cave"))
	naming := placedEntry(t, lore.HomeChat, "1", "cave", keywordSpec("The cave asks for an oath.", "cave"))
	for _, tc := range []struct {
		name    string
		entries []lore.Entry
		want    string
	}{
		{"another entry joined without naming it", []lore.Entry{plain, oath(1, everything)}, "cave"},
		{"another joined entry names it", []lore.Entry{naming, oath(1, everything)}, "cave,oath"},
		{"looking at other entries need not be switched on", []lore.Entry{naming, oath(1, lore.ScopeSpec{})}, "cave,oath"},
		{"too early a step", []lore.Entry{naming, oath(2, everything)}, "cave"},
		{"alone", []lore.Entry{oath(1, everything)}, ""},
	} {
		var names []string
		for _, m := range lore.Evaluate(tc.entries, ctx, nil) {
			names = append(names, m.Entry.Name)
		}
		if got := strings.Join(names, ","); got != tc.want {
			t.Errorf("%s: joined %q, want %q", tc.name, got, tc.want)
		}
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
	want := "# References\n\n## G1\n\n[G1,R2]\nChat lore high\n\n[G1,R3]\nChat lore A\n\n[G1,R4]\nChat lore C\n\n## G2\n\n[G2,R1]\nUniverse lore\n\n## G5\n\nMira / scar:\nChar lore"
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
	if got := lore.RenderAppendEntry(e); got != "[G1,R9]\nThe gate is sealed." {
		t.Fatalf("RenderAppendEntry = %q", got)
	}
	if got := lore.RenderUpdate(e, 2); got != "[G1,R9]\n(Updated 2, replaces all earlier versions) The gate is sealed." {
		t.Fatalf("second RenderUpdate = %q", got)
	}
	if got := lore.RenderUpdate(e, 1); got != "[G1,R9]\n(Updated) The gate is sealed." {
		t.Fatalf("RenderUpdate = %q", got)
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

// Entries that join between rebuilds get their own share, and never more than
// the pool has left unless lore may go over.
func TestAppendCapFor(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name                      string
		cfg                       lore.BudgetConfig
		ceiling, baked, transient int
		want                      int
	}{
		{"share of the ceiling", lore.BudgetConfig{MCW: 4000, AppendPercent: 10}, 1000, 0, 0, 100},
		{"smaller of the two sides", lore.BudgetConfig{MCW: 4000, AppendPercent: 10, AppendTokens: 60}, 1000, 0, 0, 60},
		{"what the pool has left", lore.BudgetConfig{MCW: 4000, AppendPercent: 50}, 1000, 700, 100, 200},
		{"a full pool", lore.BudgetConfig{MCW: 4000, AppendPercent: 50}, 1000, 1200, 0, 0},
		{"overage ignores the pool", lore.BudgetConfig{MCW: 4000, AppendPercent: 50, AllowOverage: true}, 1000, 900, 0, 500},
		{"no ceiling uses the window", lore.BudgetConfig{MCW: 4000, AppendPercent: 10}, 0, 900, 0, 400},
	} {
		if got := lore.AppendCapFor(tc.cfg, tc.ceiling, tc.baked, tc.transient); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got, tc.want)
		}
	}
}

func TestSelectUncappedOverageAndIgnoreBudget(t *testing.T) {
	t.Parallel()
	// Uncapped ceiling: baked/transient never trim.
	cfg := lore.BudgetConfig{MCW: 4000, Tokens: 0, Percent: 0, AppendPercent: 10}
	bigBaked := sizedSpec("Baked", "b", 1000, 5000, false, false)
	bigTransient := sizedSpec("Trans", "t", 1000, 3000, true, false)
	sel := lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Baked:     []lore.Entry{bigBaked},
		Transient: []lore.Entry{bigTransient},
	})
	if sel.Ceiling != 0 || !lore.IsUncapped(0, 0) {
		t.Fatalf("uncapped ceiling = %d", sel.Ceiling)
	}
	if len(sel.Baked) != 1 || len(sel.Transient) != 1 {
		t.Fatalf("uncapped trimmed entries: %+v", sel)
	}
	if sel.Overage {
		t.Fatal("uncapped selection should not report overage")
	}

	// Overage mode: all baked/transient kept; excess is actual LB.
	cfg = lore.BudgetConfig{MCW: 1000, Percent: 40, TransientPercent: 50, AppendPercent: 10, AllowOverage: true}
	overBaked := sizedSpec("BigBaked", "b", 1000, 500, false, false)
	overTransient := sizedSpec("BigTrans", "t", 1000, 300, true, false)
	sel = lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Baked:     []lore.Entry{overBaked},
		Transient: []lore.Entry{overTransient},
	})
	if len(sel.Baked) != 1 || len(sel.Transient) != 1 {
		t.Fatalf("overage trimmed baked/transient: %+v", sel)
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
	sel := lore.Select(lore.SelectionInput{
		Budget:    cfg,
		Baked:     []lore.Entry{baked},
		Transient: []lore.Entry{transient},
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
	if sel.LB != sel.BakedTokens+sel.TransientTokens {
		t.Fatalf("LB = %d, parts = %d+%d", sel.LB, sel.BakedTokens, sel.TransientTokens)
	}
	if sel.LB >= sel.Ceiling {
		t.Fatalf("underuse should not be charged: LB=%d ceiling=%d", sel.LB, sel.Ceiling)
	}
	if len(sel.Warnings) != 0 || len(sel.Dropped) != 0 || sel.Overage {
		t.Fatalf("unexpected warning/drop/overage: %+v", sel)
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

// Any one keyword is enough; word_order says how one of several words matches.
func TestWordOrder(t *testing.T) {
	texts := []string{"the iron sword", "iron and a sword", "a sword of iron", "iron only", "a bell"}
	for order, want := range map[string][]bool{
		"":                 {true, true, true, false, true},
		lore.WordsAnyOrder: {true, true, true, false, true},
		lore.WordsInOrder:  {true, true, false, false, true},
		lore.WordsPhrase:   {true, false, false, false, true},
		lore.WordsAnyWord:  {true, true, true, true, true},
	} {
		entry := placedEntry(t, lore.HomeChat, "w", "words", lore.Spec{
			Description: "x",
			Match: &lore.MatchSpec{Keyword: &lore.Keyword{
				List: []string{"bell", "iron sword"}, WordOrder: order,
			}},
		})
		for i, text := range texts {
			ctx := lore.Context{Chat: []lore.Turn{{Text: text, Role: "user", Tokens: 5}}}
			if got := len(lore.Evaluate([]lore.Entry{entry}, ctx, fixed(0))) == 1; got != want[i] {
				t.Errorf("%q on %q = %v, want %v", order, text, got, want[i])
			}
		}
	}
	bad := lore.Spec{Description: "x", Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"a"}, WordOrder: "backwards"}}}
	if err := lore.ValidateSpec(bad); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("unknown word order = %v, want validation", err)
	}
}

// Close spellings count inside each word and never change the order, and every
// keyword of a long list is searched.
func TestWordOrderWithCloseSpellings(t *testing.T) {
	fires := func(text, order string, fuzzy bool, keywords ...string) bool {
		entry := placedEntry(t, lore.HomeChat, "w", "words", lore.Spec{
			Description: "x",
			Match:       &lore.MatchSpec{Keyword: &lore.Keyword{List: keywords, WordOrder: order, Fuzzy: &fuzzy}},
		})
		ctx := lore.Context{Chat: []lore.Turn{{Text: text, Role: "user", Tokens: 5}}}
		return len(lore.Evaluate([]lore.Entry{entry}, ctx, fixed(0))) == 1
	}
	for _, tc := range []struct {
		text, order  string
		fuzzy, exact bool
	}{
		{"the midnight carnival", lore.WordsPhrase, true, true},
		{"the midnigt carnival", lore.WordsPhrase, true, false},
		{"the carnival midnight", lore.WordsPhrase, false, false},
		{"midnigt at the carnival", lore.WordsInOrder, true, false},
		{"a carnival at midnigt", lore.WordsInOrder, false, false},
		{"a carnival at midnigt", lore.WordsAnyOrder, true, false},
		{"a carnival at noon", lore.WordsAnyOrder, false, false},
	} {
		if got := fires(tc.text, tc.order, true, "midnight carnival"); got != tc.fuzzy {
			t.Errorf("%q, %s, close spellings: %v, want %v", tc.text, tc.order, got, tc.fuzzy)
		}
		if got := fires(tc.text, tc.order, false, "midnight carnival"); got != tc.exact {
			t.Errorf("%q, %s: %v, want %v", tc.text, tc.order, got, tc.exact)
		}
	}
	if !fires("a sword of iron", lore.WordsAnyOrder, false, "a a", "b b", "c c", "d d", "e e", "iron sword") {
		t.Error("the sixth keyword is not searched in any order")
	}
}

// Entries that joined are read all at once, so there the words of a keyword
// must stand as they are written.
func TestWordOrderAmongEntries(t *testing.T) {
	seed := placedEntry(t, lore.HomeChat, "seed", "seed", lore.Spec{Description: "iron from the hills, and once a sword"})
	near := placedEntry(t, lore.HomeChat, "near", "near", lore.Spec{Description: "the iron sword"})
	entry := placedEntry(t, lore.HomeChat, "w", "words", lore.Spec{
		Description: "x", Scope: lore.ScopeSpec{Lorebooks: ptrBool(true)},
		Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"iron sword"}}},
	})
	if got := lore.Evaluate([]lore.Entry{seed, entry}, lore.Context{}, fixed(0)); len(got) != 1 {
		t.Errorf("loose words chained: %+v", got)
	}
	if got := lore.Evaluate([]lore.Entry{near, entry}, lore.Context{}, fixed(0)); len(got) != 2 {
		t.Errorf("the phrase did not chain: %+v", got)
	}
}
