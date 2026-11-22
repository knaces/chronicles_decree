package universe

import "testing"

func TestScenarioLabel(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"direct_chat":                "Direct Chat",
		"late_shift_slow_burn_1on1":  "Late Shift Slow Burn 1on1",
		"knights_of_the_round_table": "Knights of the Round Table",
		"Star Trek 24th Century":     "Star Trek 24th Century",
		"":                           "",
	}
	for input, want := range cases {
		if got := ScenarioLabel(input); got != want {
			t.Fatalf("ScenarioLabel(%q) = %q, want %q", input, got, want)
		}
	}
}
