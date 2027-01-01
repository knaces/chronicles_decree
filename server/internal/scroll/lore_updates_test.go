package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
)

// Edits of placed lore append once; deleting or switching it off rebuilds.
func TestSentLoreEditsAndRemovals(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	entry := func(text string) lore.Entry {
		e := alwaysOnLore("1", "Gate", text)
		e.Ref = "chat:gate"
		return e
	}
	src := &memSource{snap: Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{entry("v1")},
	}}
	win := Window{ChatID: "edits", Profile: ProfileScene, ScopeID: "main"}
	pull := func() (Payload, string) {
		p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: testConn(8192)})
		if err != nil {
			t.Fatal(err)
		}
		var all []string
		for _, b := range p.Blocks {
			all = append(all, b.Text)
		}
		return p, strings.Join(all, "\n")
	}
	set := func(entries ...lore.Entry) { src.snap.ChatLore = entries }
	pull()

	// Two edits before a send give one update with the final text.
	set(entry("v2"))
	set(entry("v3"))
	p, text := pull()
	if p.Rebuilt || !strings.Contains(text, "v1") || strings.Contains(text, "v2") || strings.Count(text, "(Updated) v3") != 1 {
		t.Fatalf("edit: rebuilt=%v\n%s", p.Rebuilt, text)
	}
	if p, again := pull(); p.Rebuilt || again != text {
		t.Fatalf("unchanged entry changed the prompt:\n%s", again)
	}

	// Another entry added ahead of it does not move its number or repeat it.
	other := alwaysOnLore("1", "Other", "other text")
	other.Ref, other.TurnCount, other.Keywords = "chat:other", 1, nil
	moved := entry("v3")
	moved.ID = "2"
	set(other, moved)
	p, text = pull()
	if p.Rebuilt || strings.Count(text, "(Updated) v3") != 1 || !strings.Contains(text, "other text") {
		t.Fatalf("new neighbor: rebuilt=%v\n%s", p.Rebuilt, text)
	}

	// Switched off: one rebuild and no copy of it stays.
	off := moved
	off.Enabled = false
	set(other, off)
	p, text = pull()
	if !p.Rebuilt || strings.Contains(text, "v1") || strings.Contains(text, "v3") {
		t.Fatalf("switch off: rebuilt=%v\n%s", p.Rebuilt, text)
	}

	// Switched on again it appends like a newly active entry.
	set(other, moved)
	p, text = pull()
	if p.Rebuilt || !strings.Contains(text, "v3") || strings.Contains(text, "(Updated)") {
		t.Fatalf("switch on: rebuilt=%v\n%s", p.Rebuilt, text)
	}

	// Deleted: rebuild and gone.
	set(other)
	if p, text = pull(); !p.Rebuilt || strings.Contains(text, "v3") {
		t.Fatalf("delete: rebuilt=%v\n%s", p.Rebuilt, text)
	}
}

// How an entry was found may change each turn; the entry itself has not.
func TestPassedOverEntryWaitsHoweverItIsFound(t *testing.T) {
	old := lore.Entry{ID: "1", Name: "Gate", Description: "A gate.", Rank: 1}
	e := entryState{passedOver: map[string]lore.Entry{loreRef(old): old}}
	now := old
	now.Rank, now.Staying = 3, true
	if !e.waitsForRebuild(now) {
		t.Error("joined before the next build")
	}
	now.Description = "A broken gate."
	if e.waitsForRebuild(now) {
		t.Error("an edited entry may join")
	}
}
