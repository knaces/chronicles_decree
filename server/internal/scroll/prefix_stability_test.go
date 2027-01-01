package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/regex"
)

type stabilityChat struct {
	t    *testing.T
	eng  *ScrollEngine
	src  *memSource
	conn ConnectionSnapshot
}

func newStabilityChat(t *testing.T, mcw, turns int, entries ...lore.Entry) *stabilityChat {
	conn := testConn(mcw)
	rounds := 1
	conn.Scroll.Budget.Mode = "advanced"
	conn.Scroll.Budget.RecentRounds = &rounds
	conn.Scroll.Budget.RebuildTurns = 50
	c := &stabilityChat{t: t, eng: newEngineForTest(newTestClock(), func() float64 { return 0.5 }), src: &memSource{}, conn: conn}
	c.src.snap.ChatLore = entries
	for i := 0; i < turns; i++ {
		c.commit("hello", "welcome")
	}
	return c
}

// commit adds one user row and its reply.
func (c *stabilityChat) commit(user, reply string) {
	rows := append([]Row(nil), c.src.snap.Rows...)
	n := len(rows)
	id := func(i int) string { return "r" + string(rune('A'+i)) }
	c.src.snap.Rows = append(rows,
		Row{ID: id(n), Position: n + 1, Role: "user", Text: user},
		Row{ID: id(n + 1), Position: n + 2, Role: "assistant", Text: reply})
}

func (c *stabilityChat) pull(main Main) Payload {
	c.t.Helper()
	p, err := c.eng.Pull(context.Background(), c.src, PullRequest{
		Window:     Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: main},
		Connection: c.conn,
	})
	if err != nil {
		c.t.Fatal(err)
	}
	return p
}

func (c *stabilityChat) send(text string) Payload {
	c.t.Helper()
	return c.pull(Main{Kind: MainText, Text: text})
}

// reusable is the prompt text a later turn can read from the cache: everything
// through the last turn or lore append.
func reusable(p Payload) string {
	end := 0
	for i, b := range p.Blocks {
		if b.Source == SourceChatTurn || b.Source == SourceLorebookAppend {
			end = i + 1
		}
	}
	var out strings.Builder
	for _, b := range p.Blocks[:end] {
		out.WriteString(b.Role + ": " + b.Text + "\n")
	}
	return out.String()
}

func keywordLore(id, keyword, text string) lore.Entry {
	e := alwaysOnLore(id, "Entry"+id, text)
	e.TurnCount, e.Keywords = 0, []string{keyword}
	return e
}

func TestLoreAppendsKeepSentTurnsCached(t *testing.T) {
	for _, profile := range []ProfileKind{ProfileScene, ProfileUniverseShort} {
		c := newStabilityChat(t, 8192, 3, keywordLore("1", "gate", "Gate lore."), keywordLore("2", "tower", "Tower lore."))
		pull := func(text string) Payload {
			p, err := c.eng.Pull(context.Background(), c.src, PullRequest{
				Window:     Window{ChatID: "chat1", Profile: profile, Main: Main{Kind: MainText, Text: text}},
				Connection: c.conn,
			})
			if err != nil {
				t.Fatal(err)
			}
			return p
		}
		prev := pull("hello")
		for i, text := range []string{"open the gate", "walk on", "climb the tower", "rest"} {
			c.commit("hello", "reply")
			next := pull(text)
			if next.Rebuilt || next.PrefixHash != prev.PrefixHash {
				t.Fatalf("%s turn %d: rebuilt=%v, prefix changed=%v", profile, i, next.Rebuilt, next.PrefixHash != prev.PrefixHash)
			}
			if !strings.HasPrefix(reusable(next), reusable(prev)) {
				t.Fatalf("%s turn %d changed text already sent:\n%s\n---\n%s", profile, i, reusable(prev), reusable(next))
			}
			prev = next
		}
		if n := len(blocksBySource(prev.Blocks, SourceLorebookAppend)); n != 2 {
			t.Fatalf("%s: appends = %d, want 2", profile, n)
		}
	}
}

func TestAppendPathRebuildsInsteadOfDroppingTurns(t *testing.T) {
	pinned := keywordLore("1", "gate", strings.Repeat("g", 250))
	pinned.IgnoreBudget = true
	c := newStabilityChat(t, 480, 6, pinned)
	if c.send("hello"); c.send("hello").Rebuilt {
		t.Fatal("setup: second send rebuilt")
	}
	for i := 0; i < 3; i++ {
		c.commit("hello", strings.Repeat("w", 60))
		if c.send("hello").Rebuilt {
			t.Fatalf("setup: turn %d rebuilt", i)
		}
	}
	p := c.send("open the gate")
	if !p.Rebuilt {
		t.Fatal("overfull append payload did not rebuild")
	}
	turns := blocksBySource(p.Blocks, SourceChatTurn)
	rows := c.src.snap.Rows[len(c.src.snap.Rows)-len(turns):]
	for i, b := range turns {
		if b.TurnID != rows[i].ID {
			t.Fatalf("hole in history at %d: %s, want %s", i, b.TurnID, rows[i].ID)
		}
	}
	if len(turns) == 0 || p.TotalTokens > 480 {
		t.Fatalf("turns=%d total=%d", len(turns), p.TotalTokens)
	}
}

func TestLoreAppendFollowsRecursionLikeRebuild(t *testing.T) {
	first := keywordLore("1", "gate", "The gate hides a dragon.")
	only := keywordLore("2", "dragon", "Dragon lore.")
	only.Scope.Lorebooks = true
	only.Scope.RecursionMax, only.Scope.RecursionOnly = 1, 1
	only.IgnoreBudget = true
	// The shared corpus holds chat book text, which would match directly.
	first.Home, only.Home = lore.HomeCharacter, lore.HomeCharacter

	names := func(p Payload) string {
		return strings.Join(append(append([]string{}, p.LoreActivation.Baked...), p.LoreActivation.Appends...), ",")
	}
	entries := func() *stabilityChat {
		c := newStabilityChat(t, 8192, 2)
		c.src.snap.Characters = map[string]CharacterSheet{"s": {ID: "s", Name: "S", ExtraLore: []lore.Entry{first, only}}}
		return c
	}
	for text, want := range map[string]int{"open the gate": 2, "a dragon": 0} {
		rebuilt := entries().send(text)
		c := entries()
		c.send("hello")
		appended := c.send(text)
		if appended.Rebuilt || len(strings.FieldsFunc(names(appended), func(r rune) bool { return r == ',' })) != want {
			t.Fatalf("%q: rebuilt=%v appended %q, want %d entries", text, appended.Rebuilt, names(appended), want)
		}
		if got := names(rebuilt); len(got) != len(names(appended)) {
			t.Fatalf("%q: rebuild %q, append %q", text, got, names(appended))
		}
	}
}

func TestSentMessageUsesHistoryRules(t *testing.T) {
	engine, errs := regex.CompileSet(regex.RuleSet{Request: []regex.Rule{
		{Name: "h", Targets: []string{regex.TargetUserMessage}, Find: "hello", Replace: "history", History: true},
		{Name: "i", Targets: []string{regex.TargetUserMessage}, Find: "hello", Replace: "instruction", Instruction: true},
	}}, "", "")
	if len(errs) > 0 {
		t.Fatal(errs)
	}
	rows := []Row{{ID: "r1", Role: "user", Text: "hello"}}
	render := func(main Main) string {
		blocks := ResolveMain(main, rows, GroupingFullRound, nil).Blocks
		return RenderMessages(blocks, RenderRules{Regex: engine})[0].Content
	}
	for want, main := range map[string]Main{
		"history":     {Kind: MainText, Text: "hello"},
		"instruction": {Kind: MainContinue, Text: "hello"},
	} {
		if got := render(main); got != want {
			t.Fatalf("%s main rendered %q, want %q", main.Kind, got, want)
		}
	}
	if got := render(Main{Kind: MainTurnRefs, TurnIDs: []string{"r1"}}); got != "history" {
		t.Fatalf("referenced main rendered %q", got)
	}
}

func TestRowChangeRebuildsOnlyWhenPlacedInPrefix(t *testing.T) {
	ctx := context.Background()
	c := newStabilityChat(t, 8192, 3, keywordLore("1", "gate", "Gate lore."))
	first := c.send("hello")
	c.commit("hello", "old reply")
	c.send("open the gate") // anchors an append after the reply deleted next

	rows := c.src.snap.Rows
	user, reply := rows[len(rows)-2], rows[len(rows)-1]
	c.src.snap.Rows = rows[:len(rows)-1]
	c.eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeDeleted, OldestTouched: reply.ID, RefID: reply.ID})
	regen := c.pull(Main{Kind: MainTurnRefs, TurnIDs: []string{user.ID}})
	if regen.Rebuilt || regen.PrefixHash != first.PrefixHash {
		t.Fatalf("regenerate rebuilt=%v", regen.Rebuilt)
	}
	reply.Text = "new reply"
	c.src.snap.Rows = append(append([]Row(nil), rows[:len(rows)-1]...), reply)
	c.eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeEdited, OldestTouched: reply.ID, RefID: reply.ID})
	next := c.send("hello")
	if next.Rebuilt || !strings.Contains(reusable(next), "new reply") || strings.Contains(reusable(next), "old reply") {
		t.Fatalf("swipe rebuilt=%v:\n%s", next.Rebuilt, reusable(next))
	}
	if !strings.HasPrefix(reusable(next), reusable(regen)) || !strings.Contains(reusable(next), "Gate lore.") {
		t.Fatalf("append moved after its anchor was deleted:\n%s\n---\n%s", reusable(regen), reusable(next))
	}

	// A failed regenerate that puts the row back, or a move behind the prefix.
	c.eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeReordered, OldestTouched: reply.ID, RefID: reply.ID})
	if c.send("hello").Rebuilt {
		t.Fatal("a restored late row rebuilt the prompt")
	}

	// The oldest row is in the built prefix.
	c.eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeEdited, OldestTouched: rows[0].ID, RefID: rows[0].ID})
	if !c.send("hello").Rebuilt {
		t.Fatal("edit of a prefix row kept the stale prefix")
	}
	// Even without a notification, a missing prefix row rebuilds.
	c.src.snap.Rows = c.src.snap.Rows[1:]
	if !c.send("hello").Rebuilt {
		t.Fatal("missing prefix row kept the stale prefix")
	}
}

// Taking a chat back drops the lore its removed messages brought in. Lore from
// before stays sent, and a cut that touched no lore costs no rebuild.
func TestTailCutDropsLoreOfRemovedTurns(t *testing.T) {
	c := newStabilityChat(t, 8192, 3, keywordLore("1", "gate", "Gate lore."), keywordLore("2", "tower", "Tower lore."))
	c.send("hello")
	turn := func(text string) {
		c.send(text)
		c.commit("hello", "reply")
	}
	cut := func(rows int) {
		all := c.src.snap.Rows
		keep := len(all) - rows
		tail := &TailCut{LastKept: all[keep-1].ID}
		for _, r := range all[keep:] {
			tail.Removed = append(tail.Removed, r.ID)
		}
		c.src.snap.Rows = all[:keep:keep]
		c.eng.ApplyChange(context.Background(), Change{ChatID: "chat1", Kind: ChangeDeleted,
			OldestTouched: tail.Removed[0], RefID: tail.Removed[0], Tail: tail})
	}
	turn("open the gate")
	turn("walk on")
	turn("climb the tower")
	turn("rest")

	cut(2) // "rest"
	if p := c.send("wait"); p.Rebuilt || len(blocksBySource(p.Blocks, SourceLorebookAppend)) != 2 {
		t.Fatalf("cut without lore: rebuilt=%v, appends=%d", p.Rebuilt, len(blocksBySource(p.Blocks, SourceLorebookAppend)))
	}
	cut(2) // "climb the tower": its lore stands after the last kept message
	p := c.send("wait")
	text := reusable(p)
	if !p.Rebuilt || strings.Contains(text, "Tower lore.") {
		t.Fatalf("rebuilt=%v, prompt:\n%s", p.Rebuilt, text)
	}
}

// readEarlier answers with what the chat held when the pull began, while an
// edit is saved and noted before the pull gets to build.
type readEarlier struct {
	*memSource
	edit func()
}

func (s readEarlier) Snapshot(ctx context.Context, chatID string) (Snapshot, error) {
	snap, err := s.memSource.Snapshot(ctx, chatID)
	s.edit()
	return snap, err
}

func TestEditDuringAPullReachesTheNextPrompt(t *testing.T) {
	c := newStabilityChat(t, 8192, 6)
	c.send("hello")
	edit := func(text string) {
		rows := append([]Row(nil), c.src.snap.Rows...)
		rows[1].Text = text
		c.src.snap.Rows = rows
	}
	noted := func() {
		c.eng.ApplyChange(context.Background(), Change{ChatID: "chat1", Kind: ChangeEdited, RefID: c.src.snap.Rows[1].ID})
	}
	// The pull builds from the old text and is done with the note.
	src := readEarlier{memSource: c.src, edit: func() { edit("EDITED ONCE"); noted() }}
	if _, err := c.eng.Pull(context.Background(), src, PullRequest{
		Window:     Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "hello"}},
		Connection: c.conn,
	}); err != nil {
		t.Fatal(err)
	}
	if p := c.send("hello"); !strings.Contains(reusable(p), "EDITED ONCE") {
		t.Fatalf("the edit is missing from the next prompt:\n%s", reusable(p))
	}
	// The note of an edit arrives after the pull that follows the edit.
	edit("EDITED TWICE")
	if p := c.send("hello"); !strings.Contains(reusable(p), "EDITED TWICE") {
		t.Fatalf("the edit is missing while its note is on the way:\n%s", reusable(p))
	}
	if p := c.send("hello"); p.Rebuilt {
		t.Fatal("an unchanged chat was built again")
	}
}
