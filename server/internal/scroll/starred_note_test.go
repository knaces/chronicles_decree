package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

func TestQuickNoteTransientEditKeepsPrefix(t *testing.T) {
	ctx := context.Background()
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	transient, ignoreBudget := true, true
	quick := func(text string) lore.Entry {
		entry, err := lore.Normalize("Hero", lore.Spec{
			Description: text, Transient: &transient, IgnoreBudget: &ignoreBudget,
		})
		if err != nil {
			t.Fatalf("Normalize quick note: %v", err)
		}
		entry.Home = lore.HomeChat
		entry.ID = "qn"
		entry.Name = "Hero"
		return entry
	}
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{quick("first note")},
	}
	src := &memSource{snap: snap}
	win := Window{ChatID: "chat-quicknote", Profile: ProfileScene, ScopeID: "main"}
	conn := testConn(8192)
	p1, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("initial pull: %v", err)
	}
	transient1 := blocksBySource(p1.Blocks, SourceLorebookTransient)
	if len(transient1) != 1 || !strings.Contains(transient1[0].Text, "first note") {
		t.Fatalf("quick note not in transient tail: %+v", p1.Blocks)
	}
	if p1.PrefixHash == "" {
		t.Fatal("initial prefix hash empty")
	}

	// Editing the quick note re-renders the tail entry without rebuilding or
	// changing the cached prefix.
	snap.ChatLore = []lore.Entry{quick("edited note")}
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: win.ChatID, Kind: ChangeLorebook, RefID: "qn", Action: LorebookUpdated})
	p2, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("edited pull: %v", err)
	}
	if p2.Rebuilt {
		t.Fatal("quick note edit forced a rebuild")
	}
	if p2.PrefixHash != p1.PrefixHash {
		t.Fatalf("quick note edit changed prefix hash: %q -> %q", p1.PrefixHash, p2.PrefixHash)
	}
	transient2 := blocksBySource(p2.Blocks, SourceLorebookTransient)
	if len(transient2) != 1 || !strings.Contains(transient2[0].Text, "edited note") ||
		strings.Contains(transient2[0].Text, "first note") {
		t.Fatalf("quick note edit not rerendered in tail: %+v", p2.Blocks)
	}
	if got := blocksBySource(p2.Blocks, SourceLorebookBaked); len(got) != 0 {
		t.Fatalf("quick note leaked into baked lore: %+v", got)
	}
}
