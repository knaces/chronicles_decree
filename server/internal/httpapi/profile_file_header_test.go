package httpapi

import (
	"strings"
	"testing"

	"chronicles-decree/server/internal/profilefile"
)

func TestLeftOutValue(t *testing.T) {
	// The client reads the same text (src/sync/__tests__/left-out.test.ts).
	const want = "%7B%22chats%22:%5B%7B%22name%22:%22H%C3%A4fen%20100%25%22%2C%22reason%22:%22older%22%7D%5D%2C%22count%22:1%7D"
	if got := leftOutValue([]profilefile.LeftOut{{Name: "H\u00e4fen 100%", Reason: "older"}}); got != want {
		t.Fatalf("leftOutValue = %s", got)
	}
	many := make([]profilefile.LeftOut, 500)
	for i := range many {
		many[i] = profilefile.LeftOut{Name: strings.Repeat("\u6e2f", 200), Reason: "damaged"}
	}
	// A proxy in front may hold no more than 8 KiB of headers.
	if got := leftOutValue(many); len(got) > 5<<10 || !strings.Contains(got, "%22count%22:500") {
		t.Fatalf("%d bytes", len(got))
	}
}
