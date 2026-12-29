package scroll

import (
	"context"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/lore"
)

func TestDeathTTLZeroAndEviction(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}}}
	src := &memSource{snap: snap}
	ctx := context.Background()
	// TTL 0 disables idle chain reset; death 0 keeps until forgotten.
	connKeep := testConn(8192)
	connKeep.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{TTLSeconds: 0, DeathSeconds: 0, PreviousResponseID: "on"}}
	win := Window{ChatID: "chat-keep", Profile: ProfileScene, ScopeID: "main"}
	key := keyOf(t, win, snap, connKeep)
	src.snap = snap
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: connKeep}); err != nil {
		t.Fatalf("keep pull: %v", err)
	}
	eng.RecordResponse(key, "resp-keep")
	// Only the disabled idle TTL could expire the chain.
	clock.Advance(5 * time.Second)
	src.snap = snap
	after, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: connKeep})
	if err != nil {
		t.Fatalf("keep pull 2: %v", err)
	}
	if after.PreviousResponseID != "resp-keep" || after.Rebuilt {
		t.Fatalf("ttl/death 0 did not keep chain: id=%q rebuilt=%v", after.PreviousResponseID, after.Rebuilt)
	}
	eng.ForgetChat("chat-keep")

	// Death TTL evicts entries on the next pull sweep.
	connDeath := testConn(8192)
	connDeath.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{TTLSeconds: 0, DeathSeconds: 1}}
	winA := Window{ChatID: "chat-death-a", Profile: ProfileScene, ScopeID: "main"}
	winB := Window{ChatID: "chat-death-b", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: winA, Connection: connDeath}); err != nil {
		t.Fatalf("death a: %v", err)
	}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: winB, Connection: connDeath}); err != nil {
		t.Fatalf("death b: %v", err)
	}
	clock.Advance(2 * time.Second)
	// Pull A sweeps B and recreates A fresh; count stays 1 (only A).
	if _, err := eng.Pull(ctx, src, PullRequest{Window: winA, Connection: connDeath}); err != nil {
		t.Fatalf("death a2: %v", err)
	}
	if eng.EntryCount() != 1 {
		t.Fatalf("death sweep entry count = %d, want 1", eng.EntryCount())
	}
}

func TestLoreAppendCapDeferredUntilRebuild(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := Snapshot{
		Rows: []Row{
			{ID: "r1", Position: 1, Role: "user", Text: "hello"},
			{ID: "r2", Position: 2, Role: "user", Text: "there"},
		},
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat-defer", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
		t.Fatalf("initial: %v", err)
	}
	huge := lore.Entry{
		Home: lore.HomeChat, ID: "huge", Name: "Huge", Enabled: true,
		Description: strings.Repeat("lore ", 200),
		Scope:       defaultLoreScope(), TurnType: lore.TurnAny,
		Keywords: []string{"gate"}, Fuzzy: true, WordOrder: lore.WordsAnyOrder,
		Priority:   lore.DefaultPriority,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
	}
	snap.ChatLore = []lore.Entry{huge}
	snap.Rows = append(snap.Rows, Row{ID: "r3", Position: 3, Role: "user", Text: "the gate opens"})
	src.snap = snap
	p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("deferred pull: %v", err)
	}
	if p.Rebuilt {
		t.Fatal("deferred append forced a rebuild")
	}
	if got := blocksBySource(p.Blocks, SourceLorebookAppend); len(got) != 0 {
		t.Fatalf("over-cap append inserted: %+v", got)
	}
	if got := blocksBySource(p.Blocks, SourceLorebookBaked); len(got) != 0 {
		t.Fatalf("deferred append baked: %+v", got)
	}
	if !strings.Contains(strings.Join(p.Warnings, " "), "append budget deferred") {
		t.Fatalf("missing deferral warning: %v", p.Warnings)
	}
	// A later structural rebuild re-plans the deferred reference.
	eng.ApplyChange(ctx, Change{ChatID: "chat-defer", Kind: ChangeSettings})
	p2, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("rebuild: %v", err)
	}
	if got := blocksBySource(p2.Blocks, SourceLorebookBaked); len(got) != 1 {
		t.Fatalf("rebuild did not bake deferred reference: %+v", got)
	}
}

func characterVariantEntry(t *testing.T, variant lore.Variant, id, name string, spec lore.Spec) lore.Entry {
	t.Helper()
	_, entry, err := lore.NormalizeVariant(variant, name, spec)
	if err != nil {
		t.Fatalf("NormalizeVariant(%s): %v", variant, err)
	}
	entry.Home = lore.HomeCharacter
	entry.ID = id
	entry.Name = ""
	entry.Self = name
	entry.Character = name
	return entry
}

// characterNote is a transient entry of a character that waits for its name.
func characterNote(t *testing.T, id, name, text string) lore.Entry {
	t.Helper()
	on, off := true, false
	return characterVariantEntry(t, lore.VariantCharacterDescription, id, name, lore.Spec{Description: text, Transient: &on,
		Surfaces: []string{"user"}, Scope: lore.ScopeSpec{ActiveParty: &off}, Match: &lore.MatchSpec{Keyword: &lore.Keyword{List: []string{"{{self}}"}, Fuzzy: &on}}})
}

func TestCharacterSynthesisAndSelfPrefix(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	descEntry := characterVariantEntry(t, lore.VariantCharacterDescription, "sheet-1:description", "Mira",
		lore.Spec{Description: "{{self}} is a scout."})
	noteEntry := characterNote(t, "sheet-1:note:0", "Mira", "{{self}} has an old scar.")
	sheet := CharacterSheet{
		ID: "sheet-1", Name: "Mira",
		Description:      "{{self}} is a scout.",
		DescriptionEntry: &descEntry,
		ExtraLore: []lore.Entry{noteEntry, {
			Home: lore.HomeCharacter, ID: "scar", Name: "scar", Enabled: true,
			Description: "The scar is a map.",
			Scope:       defaultLoreScope(), TurnType: lore.TurnAny,
			Keywords: []string{"scar"}, Fuzzy: true, WordOrder: lore.WordsAnyOrder,
			Priority:   lore.DefaultPriority,
			MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
		}},
	}
	snap := Snapshot{
		Rows:       []Row{{ID: "r1", Position: 1, Role: "user", Text: "Mira shows her scar."}},
		Characters: map[string]CharacterSheet{"sheet-1": sheet},
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	p, err := eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-char", Profile: ProfileScene, ScopeID: "main"},
		Connection: conn,
	})
	if err != nil {
		t.Fatalf("character pull: %v", err)
	}
	baked := blocksBySource(p.Blocks, SourceLorebookBaked)
	if len(baked) != 1 {
		t.Fatalf("baked = %+v", baked)
	}
	text := baked[0].Text
	if !strings.Contains(text, "## G5") || !strings.Contains(text, "Mira:\nMira is a scout.") ||
		!strings.Contains(text, "Mira / scar:\nThe scar is a map.") {
		t.Fatalf("character baked text:\n%s", text)
	}
	trans := blocksBySource(p.Blocks, SourceLorebookTransient)
	if len(trans) != 1 || !strings.Contains(trans[0].Text, "Mira:\nMira has an old scar.") {
		t.Fatalf("character transient = %+v", trans)
	}
	if strings.Contains(text+strings.Join(blockTexts(trans), ""), "{{self}}") {
		t.Fatal("self token stayed literal")
	}
}

func blockTexts(blocks []Block) []string {
	out := make([]string, len(blocks))
	for i, b := range blocks {
		out[i] = b.Text
	}
	return out
}
