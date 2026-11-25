package defaults_test

import (
	"testing"

	"chronicles-decree/server/src/defaults"
)

// TestStarterIncludes pins the first-load selection rules: names match a
// card's name or display name case-insensitively, the two lists stay
// separate, and an empty policy selects nothing (never everything).
func TestStarterIncludes(t *testing.T) {
	t.Parallel()
	starter := defaults.Starter{
		Universes:  []string{"LIES", " Direct Chat ", ""},
		Characters: []string{"Ada Lovelace"},
	}
	cases := []struct {
		name      string
		universes bool
		item      string
		display   string
		want      bool
	}{
		{"display name matches", true, "7L7_LIES", "LIES", true},
		{"name matches", true, "7L7_Tavern", "7L7_Tavern", false},
		{"case and padding", true, "7L7_Direct Chat", "Direct Chat", true},
		{"character list", false, "Ada Lovelace", "7L7_Ada Lovelace", true},
		{"character not a universe", true, "Ada Lovelace", "Ada Lovelace", false},
		{"unlisted", false, "Aristotle", "7L7_Aristotle", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := starter.Includes(tc.universes, tc.item, tc.display); got != tc.want {
				t.Fatalf("Includes = %v, want %v", got, tc.want)
			}
		})
	}

	empty := defaults.Starter{}
	if empty.Includes(true, "LIES", "LIES") || empty.Includes(false, "Aristotle", "Aristotle") {
		t.Fatal("an empty starter policy must select nothing")
	}
}
