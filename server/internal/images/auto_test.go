package images

import (
	"testing"

	"chronicles-decree/server/internal/scroll"
)

// A picture of an older reply is written from the story up to that turn.
func TestRowsThroughReply(t *testing.T) {
	rows := []scroll.Row{{ID: "u1", Role: "user"}, {ID: "a1", Role: "assistant"}, {ID: "p1", Role: "assistant"}, {ID: "u2", Role: "user"}, {ID: "a2", Role: "assistant"}, {ID: "g2", Role: "assistant", Origin: "greeting"}}
	for id, want := range map[string]int{"": 6, "a1": 3, "a2": 5, "gone": 6} {
		if got := len(rowsThroughReply(rows, id)); got != want {
			t.Errorf("%q: %d rows, want %d", id, got, want)
		}
	}
}
