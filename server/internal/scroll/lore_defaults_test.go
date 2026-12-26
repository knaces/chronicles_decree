package scroll

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

// The shipped caps bake a normal lorebook whole and still let lore that
// triggers later join the prompt without a rebuild.
func TestDefaultLoreCapsBakeAndAppend(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(16384)

	var snap Snapshot
	for i := 0; i < 8; i++ {
		snap.ChatLore = append(snap.ChatLore,
			alwaysOnLore(fmt.Sprintf("a%d", i), fmt.Sprintf("Always%d", i), strings.Repeat("x", 150)))
	}
	snap.ChatLore = append(snap.ChatLore, lore.Entry{
		Home: lore.HomeChat, ID: "gate", Name: "Gate", Enabled: true,
		Description: strings.Repeat("g", 150),
		Scope:       defaultLoreScope(), TurnType: lore.TurnAny,
		Keywords: []string{"gate"}, Priority: lore.DefaultPriority,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
	})
	snap.Rows = []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-default-caps", Profile: ProfileScene, ScopeID: "main"}

	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	if act := first.LoreActivation; len(act.Baked) != 8 || len(act.Dropped) != 0 {
		t.Fatalf("baked %v dropped %v, want all 8 always-on entries", act.Baked, act.Dropped)
	}

	snap.Rows = append(snap.Rows,
		Row{ID: "r2", Position: 2, Role: "assistant", Text: "hi"},
		Row{ID: "r3", Position: 3, Role: "user", Text: "the gate opens"})
	src.snap = snap
	next, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("append: %v", err)
	}
	if next.Rebuilt {
		t.Fatalf("triggered lore forced a rebuild: %v", next.Warnings)
	}
	if got := blocksBySource(next.Blocks, SourceLorebookAppend); len(got) != 1 {
		t.Fatalf("appended lore = %d, want 1: %v", len(got), next.Warnings)
	}
}
