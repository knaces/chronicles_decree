package scroll

import (
	"strings"
	"testing"
)

func TestBudgetHintsNameTheCause(t *testing.T) {
	report := func(instructions, loreTokens, room int) BudgetReport {
		return BudgetReport{MCW: 1000, Available: room, Hard: BudgetHard{Instructions: instructions, Lore: loreTokens}}
	}
	for _, tc := range []struct {
		name   string
		report BudgetReport
		round  int
		cause  string // empty: no hint
	}{
		{"room for a round", report(100, 100, 500), 400, ""},
		{"instructions", report(600, 100, 200), 300, CauseInstructions},
		{"lore", report(100, 700, 100), 300, CauseLore},
		{"small window", report(100, 100, 200), 300, CauseContext},
		{"empty chat, no room", report(950, 0, 50), 0, CauseInstructions},
	} {
		hint, tight := appendHint(tc.report, tc.round, 0)
		if tight != (tc.cause != "") || hint.Cause != tc.cause {
			t.Errorf("%s: hint = %+v tight=%v", tc.name, hint, tight)
		}
		if tight && (hint.Kind != HintAppend || !strings.HasPrefix(hint.Message, "tight context")) {
			t.Errorf("%s: hint = %+v", tc.name, hint)
		}
	}
}

// A larger context is only advised when the model takes one.
func TestTightCauseRespectsTheModelLimit(t *testing.T) {
	for _, tc := range []struct {
		limit int
		want  string
	}{
		{0, "raise the context size if the model allows it"},
		{64000, "raise the context size,"},
		{32000, "use a model with a larger context"},
	} {
		if _, advice := tightCause(32000, tc.limit, 100, 100); !strings.Contains(advice, tc.want) {
			t.Errorf("limit %d: %q, want %q", tc.limit, advice, tc.want)
		}
	}
}

func TestRebuildHintCountsOnlyRoom(t *testing.T) {
	// One letter per turn, oldest first: a = append, r = room, any other = a
	// rebuild for another reason.
	turns := func(size int, history string) []PromptBuild {
		var out []PromptBuild
		for i := len(history) - 1; i >= 0; i-- {
			b := PromptBuild{ContextSize: size, Instructions: size / 10}
			switch history[i] {
			case 'a':
			case 'r':
				b.Rebuilt, b.Reason = true, BuildRoom
			default:
				b.Rebuilt, b.Reason = true, BuildSettings
			}
			out = append(out, b)
		}
		return out
	}
	for _, tc := range []struct {
		name    string
		size    int
		history string
		want    bool
	}{
		{"no turns", 32768, "", false},
		{"every turn", 32768, "nrrr", true},
		{"two are not a habit", 32768, "nrr", false},
		{"other reasons", 32768, "nsssssss", false},
		{"every other turn is a cycle, 32k", 32768, "rararara", false},
		{"most turns at 32k", 32768, "rrarrarr", true},
		{"every other turn is normal at 8k", 8192, "rararara", false},
		{"most turns at 8k", 8192, "rrarrarr", true},
		{"every third turn, 128k", 131072, "raaraaraaraaraaraaraaraaraaraara", true},
		{"every fifth turn is a cycle, 128k", 131072, "raaaaraaaaraaaaraaaaraaaaraaaara", false},
		{"it stopped", 32768, "rrrraaaa", false},
	} {
		hint, often := RebuildHint(turns(tc.size, tc.history))
		if often != tc.want {
			t.Errorf("%s: hint = %+v, want %v", tc.name, hint, tc.want)
		}
		if often && (hint.Kind != HintRebuilds || hint.Cause != CauseContext) {
			t.Errorf("%s: hint = %+v", tc.name, hint)
		}
	}
	// A changed context size starts over.
	if hint, often := RebuildHint(append(turns(65536, "r"), turns(32768, "rrrrrr")...)); often {
		t.Errorf("after raising the size: %+v", hint)
	}
}
