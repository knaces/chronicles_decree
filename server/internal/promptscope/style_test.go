package promptscope

import (
	"slices"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestScopeWithStyle(t *testing.T) {
	for _, tc := range []struct{ raw, want []string }{
		{nil, []string{"user", "party", "universe"}},
		{[]string{"Free-Form", "universe", "user"}, []string{"user", "universe", "free-form"}},
		{[]string{"narrator", "narrative"}, []string{"user", "universe", "narrative"}},
		{[]string{"narrative"}, []string{"user", "party", "universe", "narrative"}},
		{[]string{"party", "free-form", "narrative"}, []string{"party"}},
	} {
		if got, err := NormalizeScope(tc.raw); err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("NormalizeScope(%v) = %v, %v, want %v", tc.raw, got, err, tc.want)
		}
	}
	if _, err := NormalizeScope([]string{"storyteller"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown word: %v", err)
	}
	set, meant, err := ForStyle([]string{"user", "universe", "narrative"}, Narrative)
	if err != nil || !meant || !set.Equal(Set{User, Universe}) {
		t.Fatalf("ForStyle = %v, %v, %v", set, meant, err)
	}
	if _, meant, _ = ForStyle([]string{"user", "narrative"}, FreeForm); meant {
		t.Fatal("a narrative instruction is not for a free-form party")
	}
	if _, meant, _ = ForStyle([]string{"user"}, FreeForm); !meant {
		t.Fatal("no style means any")
	}
}

func TestNormalizeStyles(t *testing.T) {
	for _, tc := range []struct{ raw, want []string }{
		{nil, []string{}},
		{[]string{" Narrative "}, []string{"narrative"}},
		{[]string{"free-form", "narrative"}, []string{}},
	} {
		if got, err := NormalizeStyles(tc.raw); err != nil || !slices.Equal(got, tc.want) {
			t.Errorf("NormalizeStyles(%v) = %v, %v, want %v", tc.raw, got, err, tc.want)
		}
	}
	if _, err := NormalizeStyles([]string{"party"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("a surface is no style: %v", err)
	}
}
