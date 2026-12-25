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
	seed := Entry{Home: HomeChat, ID: "1", Name: "seed", Enabled: true, Description: "the dragon"}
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
	entry, err := Normalize("Rumor", Spec{Description: "text", Cooldown: ptr(2)})
	if err != nil {
		t.Fatal(err)
	}
	if !entry.Transient {
		t.Fatal("an entry with a cooldown must be transient")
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
	} {
		if err := ValidateSpec(spec); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s = %v, want validation", name, err)
		}
	}
}
