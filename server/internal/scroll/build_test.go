package scroll

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/lore"
)

// Every rebuild reports why, and a reason that would have rebuilt anyway wins
// over room.
func TestPromptBuildReasons(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()
	gate := alwaysOnLore("1", "Gate", "gate text")
	gate.Ref = "chat:gate"
	five := 5
	src := &memSource{snap: Snapshot{
		Rows:     []Row{{ID: "a", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{gate},
		Settings: ChatSettings{RebuildTurns: &five},
	}}
	conn := testConn(1500)
	conn.InputLimit = 9000
	win := Window{ChatID: "why", Profile: ProfileScene, ScopeID: "main"}
	pull := func(step string, want BuildReason) {
		t.Helper()
		p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		if err != nil {
			t.Fatalf("%s: %v", step, err)
		}
		b := p.Build
		if b == nil || b.Rebuilt != p.Rebuilt || b.Rebuilt != (want != "") || b.Reason != want {
			t.Fatalf("%s: build = %+v rebuilt=%v, want %q", step, b, p.Rebuilt, want)
		}
		if b.ContextSize != conn.ContextSize || b.ContextLimit != 9000 {
			t.Fatalf("%s: sizes = %+v", step, b)
		}
	}
	addRow := func(id, text string) {
		src.snap.Rows = append(src.snap.Rows, Row{ID: id, Position: len(src.snap.Rows) + 1, Role: "user", Text: text})
	}

	pull("first", BuildNew)
	pull("unchanged", "")

	eng.ApplyChange(ctx, Change{ChatID: "why", Kind: ChangeSettings})
	pull("settings", BuildSettings)
	eng.ApplyChange(ctx, Change{ChatID: "why", Kind: ChangeReordered})
	pull("moved turns", BuildHistory)

	src.snap.ChatLore = nil
	pull("lore removed", BuildLore)

	clock.Advance(2 * DefaultTTLSeconds * time.Second)
	pull("cache lifetime", BuildExpired)

	addRow("b", strings.Repeat("x", 400))
	pull("a long turn fits", "")
	addRow("c", strings.Repeat("y", 400))
	addRow("d", strings.Repeat("z", 400))
	addRow("d2", strings.Repeat("w", 400))
	pull("no room", BuildRoom)

	eng.ApplyChange(ctx, Change{ChatID: "why", Kind: ChangeSettings})
	addRow("e", strings.Repeat("v", 400))
	pull("settings and no room", BuildSettings)

	for _, id := range []string{"f", "g", "h", "i", "j"} {
		addRow(id, "short")
	}
	pull("planned", BuildInterval)

	// A preview predicts and leaves the reason for the real call.
	eng.ApplyChange(ctx, Change{ChatID: "why", Kind: ChangeSettings})
	if _, err := eng.Preview(ctx, src, PullRequest{Window: win, Connection: conn, Preview: true}); err != nil {
		t.Fatal(err)
	}
	pull("after a preview", BuildSettings)
	pull("reason is spent", "")
}
