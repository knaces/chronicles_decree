package lore

import (
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func ptr[T any](v T) *T { return &v }

func TestProbabilityGateFiltersOtherTriggers(t *testing.T) {
	entry, err := Normalize("Gate", Spec{
		Description: "text", Probability: ptr(50.0), ProbabilityGate: ptr(true),
		Match: &MatchSpec{Keyword: &Keyword{List: []string{"dragon"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	hit := Context{Chat: []Turn{{Role: "user", Text: "a dragon lands"}}}
	miss := Context{Chat: []Turn{{Role: "user", Text: "a quiet road"}}}
	for _, tc := range []struct {
		name string
		ctx  Context
		roll float64
		want int
	}{{"keyword and roll", hit, 0.1, 1}, {"keyword, failed roll", hit, 0.9, 0}, {"roll without keyword", miss, 0.1, 0}} {
		rolls := 0
		got := Evaluate([]Entry{entry}, tc.ctx, func() float64 { rolls++; return tc.roll })
		if len(got) != tc.want || rolls != 1 {
			t.Fatalf("%s: matches %d rolls %d, want %d and 1", tc.name, len(got), rolls, tc.want)
		}
		if tc.want == 1 && got[0].Placement != PlacementTransient {
			t.Fatalf("%s: placement %q, want transient", tc.name, got[0].Placement)
		}
	}
}

func TestProbabilityGateHoldsInRecursion(t *testing.T) {
	seed := Entry{Home: HomeChat, ID: "1", Name: "seed", Enabled: true, TurnCount: 1, Description: "the dragon"}
	gated, err := Normalize("gated", Spec{
		Description: "hoard", Probability: ptr(50.0), ProbabilityGate: ptr(true),
		Scope: ScopeSpec{Lorebooks: ptr(true)},
		Match: &MatchSpec{Keyword: &Keyword{List: []string{"dragon"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	gated.Home, gated.ID = HomeChat, "2"
	for roll, want := range map[float64]int{0.1: 2, 0.9: 1} {
		rolls := 0
		got := Evaluate([]Entry{seed, gated}, Context{}, func() float64 { rolls++; return roll })
		if len(got) != want || rolls != 1 {
			t.Fatalf("roll %v: matches %d rolls %d, want %d and 1", roll, len(got), rolls, want)
		}
	}
}

func TestCooldownWindow(t *testing.T) {
	entry, err := Normalize("Rumor", Spec{Description: "text", Transient: ptr(true), Cooldown: ptr(2)})
	if err != nil {
		t.Fatal(err)
	}
	last := map[string]int{entry.CooldownKey(): 5}
	// 5 is the placing turn, 6 and 7 the window, 4 a chat rolled back past it.
	for replies, want := range map[int]int{4: 1, 5: 1, 6: 0, 7: 0, 8: 1} {
		if got := Evaluate([]Entry{entry}, Context{ReplyCount: replies, LastPlaced: last}, nil); len(got) != want {
			t.Fatalf("reply count %d: %d matches, want %d", replies, len(got), want)
		}
	}
}

func TestGateAndCooldownValidation(t *testing.T) {
	for name, spec := range map[string]Spec{
		"gate without probability": {Description: "x", ProbabilityGate: ptr(true)},
		"negative cooldown":        {Description: "x", Cooldown: ptr(-1)},
		"negative sticky":          {Description: "x", Sticky: ptr(-1)},
	} {
		if err := ValidateSpec(spec); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s = %v, want validation", name, err)
		}
	}
}

// Ordinary lore keeps the numbers in its spec and ignores them; a chance makes
// an entry that has them transient throughout.
func TestStayAndCooldownNeedATransientEntry(t *testing.T) {
	keyword := &MatchSpec{Keyword: &Keyword{List: []string{"storm"}}}
	for name, tc := range map[string]struct {
		spec Spec
		used bool
	}{
		"ordinary":    {Spec{Match: keyword}, false},
		"no chance":   {Spec{Match: keyword, Probability: ptr(0.0)}, false},
		"transient":   {Spec{Match: keyword, Transient: ptr(true)}, true},
		"chance":      {Spec{Match: keyword, Probability: ptr(10.0)}, true},
		"chance gate": {Spec{Match: keyword, Probability: ptr(10.0), ProbabilityGate: ptr(true)}, true},
	} {
		tc.spec.Description, tc.spec.Sticky, tc.spec.Cooldown = "text", ptr(2), ptr(3)
		e, err := Normalize("e", tc.spec)
		if err != nil {
			t.Fatal(err)
		}
		if (e.Sticky == 2 && e.Cooldown == 3) != tc.used || (e.Sticky != 0) != tc.used || e.Transient != tc.used {
			t.Errorf("%s: sticky %d cooldown %d transient %v, want used %v", name, e.Sticky, e.Cooldown, e.Transient, tc.used)
		}
	}
}

// The entry fires on turn 3 (two replies before it), stays 2 turns, rests 1,
// and then fires on new text only.
func TestStayThenCooldown(t *testing.T) {
	entry, err := Normalize("Rumor", Spec{
		Description: "text", Transient: ptr(true), TurnType: TurnAny, Sticky: ptr(2), Cooldown: ptr(1),
		Match: &MatchSpec{MatchTurns: ptr(20), Keyword: &Keyword{List: []string{"storm"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	last := map[string]int{entry.CooldownKey(): 2}
	// storms are the turns whose user message has the keyword.
	at := func(replies int, storms ...int) []Match {
		var chat []Turn
		for turn := 1; turn <= replies+1; turn++ {
			text := "calm"
			for _, storm := range storms {
				if storm == turn {
					text = "a storm"
				}
			}
			chat = append(chat, Turn{Role: "user", Text: text})
			if turn <= replies {
				chat = append(chat, Turn{Role: "assistant", Text: "it goes on"})
			}
		}
		return Evaluate([]Entry{entry}, Context{Chat: chat, ReplyCount: replies, LastPlaced: last}, nil)
	}
	for _, tc := range []struct {
		name    string
		replies int
		storms  []int
		want    bool
		staying bool
	}{
		{"the turn itself again", 2, []int{3}, true, false},
		{"stays", 3, nil, true, true},
		{"stays, triggered or not", 4, []int{5}, true, true},
		{"rests", 5, []int{6}, false, false},
		{"old text is used up", 6, []int{3, 5, 6}, false, false},
		{"new text", 6, []int{7}, true, false},
		{"new text is still in range later", 8, []int{7}, true, false},
	} {
		got := at(tc.replies, tc.storms...)
		if (len(got) == 1) != tc.want || tc.want && (got[0].Entry.Staying != tc.staying || got[0].Placement != PlacementTransient) {
			t.Errorf("%s: %+v", tc.name, got)
		}
	}
}

// A chance is not rolled while the entry stays or rests.
func TestStayAndCooldownRollNoChance(t *testing.T) {
	for _, gate := range []bool{false, true} {
		entry, err := Normalize("Event", Spec{
			Description: "text", Probability: ptr(50.0), ProbabilityGate: ptr(gate), Sticky: ptr(1), Cooldown: ptr(1),
		})
		if err != nil {
			t.Fatal(err)
		}
		last := map[string]int{entry.CooldownKey(): 0}
		for replies, want := range map[int][2]int{0: {1, 1}, 1: {1, 0}, 2: {0, 0}, 3: {1, 1}} {
			rolls := 0
			got := Evaluate([]Entry{entry}, Context{ReplyCount: replies, LastPlaced: last}, func() float64 { rolls++; return 0 })
			if len(got) != want[0] || rolls != want[1] {
				t.Errorf("gate %v, %d replies: %d matches, %d rolls, want %v", gate, replies, len(got), rolls, want)
			}
		}
	}
}

// What the party and the universe say after a main response belongs to its
// turn, so a cooldown that covers the turn uses it up too.
func TestCooldownUsesUpTheReactionsOfItsTurn(t *testing.T) {
	entry, err := Normalize("Rumor", Spec{
		Description: "text", Transient: ptr(true), TurnType: TurnAny, Cooldown: ptr(1),
		Match: &MatchSpec{MatchTurns: ptr(20), Keyword: &Keyword{List: []string{"storm"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	last := map[string]int{entry.CooldownKey(): 0}
	fires := func(party, reaction, user string) bool {
		chat := []Turn{
			{Role: "user", Text: "a storm"}, {Role: "assistant", Text: "calm"},
			{Role: "user", Text: "calm"}, {Role: "assistant", Text: "calm"},
			{Role: "assistant", Origin: "party", Member: "1", Text: party}, {Role: "assistant", Origin: "universe", Text: reaction},
			{Role: "user", Text: user},
		}
		return len(Evaluate([]Entry{entry}, Context{Chat: chat, ReplyCount: 2, LastPlaced: last}, nil)) == 1
	}
	if fires("a storm", "a storm", "calm") {
		t.Error("what was said on the resting turn fired it")
	}
	if !fires("calm", "calm", "a storm") {
		t.Error("the new message did not fire it")
	}
}
