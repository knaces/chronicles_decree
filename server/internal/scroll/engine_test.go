package scroll

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/promptscope"
)

type memSource struct {
	snap Snapshot
	err  error
}

func (m *memSource) Snapshot(context.Context, string) (Snapshot, error) {
	return m.snap, m.err
}

type runeTokenizer struct{}

func (runeTokenizer) Count(text string) int { return len([]rune(text)) }
func (runeTokenizer) Encoding() string      { return "rune" }

type testClock struct{ t time.Time }

func newTestClock() *testClock {
	return &testClock{t: time.Unix(1700000000, 0)}
}
func (c *testClock) Now() time.Time { return c.t }
func (c *testClock) Advance(d time.Duration) {
	c.t = c.t.Add(d)
}

func testConn(mcw int) ConnectionSnapshot {
	return ConnectionSnapshot{
		ID:               "conn-1",
		ProviderIdentity: "prov-a",
		IdentityResolved: true,
		ContextSize:      mcw,
		Tokenizer:        runeTokenizer{},
		Scroll: &ConnectionScroll{Cache: ScrollCacheConfig{
			TTLSeconds: DefaultTTLSeconds, DeathSeconds: DefaultDeathSeconds,
			PreviousResponseID: "on", PromptCacheKey: "auto",
		}},
	}
}

func newEngineForTest(clock *testClock, randFn func() float64) *ScrollEngine {
	return NewEngine(EngineOptions{
		Clock: func() time.Time {
			if clock == nil {
				return time.Unix(1700000000, 0)
			}
			return clock.Now()
		},
		Rand: randFn,
	})
}

func alwaysOnLore(id, name, desc string) lore.Entry {
	return lore.Entry{
		Home: lore.HomeChat, ID: id, Name: name, Enabled: true, TurnCount: 1,
		Description: desc, Priority: lore.DefaultPriority,
		Scope: defaultLoreScope(), TurnType: lore.TurnAny,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
		Fuzzy: true, WordOrder: lore.WordsAnyOrder,
	}
}

func richSnapshot() Snapshot {
	rows := make([]Row, 0, 6)
	for i := 1; i <= 6; i++ {
		rows = append(rows, Row{
			ID: "u" + string(rune('0'+i)), Position: i,
			Role: "user", Text: "row" + string(rune('0'+i)),
		})
	}
	return Snapshot{
		Rows: rows,
		Settings: ChatSettings{
			UserDisplayName: "Knace",
		},
		ChatLore: []lore.Entry{alwaysOnLore("ref", "Gate", "Lore text.")},
		Card: &Card{
			ID: "card", Name: "CYOA",
			Instructions: []Instruction{
				{ID: "i1", Name: "core", Text: "Card rules {{self}}", DefaultToggle: true},
			},
			PostInstructions: []Instruction{
				{ID: "p1", Name: "post", Text: "Card post", DefaultToggle: true},
			},
			Example: "Example text",
		},
		Scenario: &Scenario{
			ID: "sc", Name: "scenario",
			Instruction: "Scenario rules {{self}}", PostInstruction: "Scenario post",
		},
		Promptbook: []PromptbookEntry{
			{ID: "pb1", Name: "pb-instr", Placement: "instruction", Text: "Promptbook instruction"},
			{ID: "pb2", Name: "pb-post", Placement: "post", Text: "Promptbook post"},
		},
		Scroll: ScrollSettings{Promptbook: []string{"pb1", "pb2"}},
		Party: PartyRoster{Members: []PartyMember{
			{ID: "0", Name: "Knace", IsUser: true, Enabled: true},
			{ID: "1", Name: "Mira", Enabled: true, Present: true},
		}},
		ActionWriter:     "Write actions.",
		FinalInstruction: "Final direct.",
		Extensions: &ExtensionSnapshot{
			Definitions: []ExtensionDefinition{{
				ExtUID: "ext1", Name: "Stats", Enabled: true,
				Namespaces: []ExtensionNamespace{{Namespace: "stats", Label: "Stats"}},
			}},
			Records: []ExtensionRecord{{
				ExtUID: "ext1", Namespace: "stats", Entry: "hp", ValueJSON: "10",
			}},
		},
		PartyPrompts: PartyPrompts{
			Pre: "Party pre", Example: "Party example",
			Profile: []Block{{
				Section: SectionVolatile, Source: SourcePartyPrompt,
				Name: "profile", Role: "system", Text: "Party profile",
			}},
			MemberInfo: "Member info", Post: "Party post",
		},
		UniversePrompts: UniversePrompts{
			Reactions: "They react", ReactionHeader: "<react>", ReactionFooter: "</react>",
			Pacing: "Pace", Post: "Respond", PostName: "party",
			Final: "Party final", FinalName: "party-final",
		},
		ImagePrompts: ImagePrompts{
			Pre: "Image pre", Style: "Image style", Scenario: "Image scenario", Focus: "Image focus",
			Post: "Image post",
		},
		RequestRuleRevision: "rev1",
	}
}

func keyOf(t *testing.T, win Window, snap Snapshot, conn ConnectionSnapshot) EntryKey {
	t.Helper()
	key, err := ResolveEntryKey(win, snap, conn)
	if err != nil {
		t.Fatalf("ResolveEntryKey: %v", err)
	}
	return key
}

func blockSummaries(blocks []Block) []string {
	out := make([]string, 0, len(blocks))
	for _, b := range blocks {
		out = append(out, string(b.Source)+"|"+string(b.Section)+"|"+b.Text)
	}
	return out
}

func assertOrder(t *testing.T, got []Block, want [][2]string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("block count = %d, want %d\n got: %v\nwant: %v", len(got), len(want), blockSummaries(got), want)
	}
	for i, w := range want {
		if string(got[i].Source) != w[0] || string(got[i].Section) != w[1] {
			t.Fatalf("block %d = %s|%s, want %s|%s\n got: %v", i, got[i].Source, got[i].Section, w[0], w[1], blockSummaries(got))
		}
	}
}

// Work that follows every reply (summary and compressed text for recent rows,
// party flow state) must not cost the cached prefix.
func TestDerivedTextChangeRebuildsOnlyWhenPlaced(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	zero, compressed, verbatimShare := 0.0, 0.2, 0.3
	conn := testConn(2000)
	conn.Scroll = &ConnectionScroll{Budget: ScrollBudgetConfig{
		Mode:   "advanced",
		Shares: BudgetShares{Reserved: &zero, Verbatim: &verbatimShare, Compression: &compressed},
	}}
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "new"}}
	snap := Snapshot{}
	for i := 0; i < 12; i++ {
		snap.Rows = append(snap.Rows, Row{
			ID: "r" + string(rune('a'+i)), Position: i + 1, Role: "user",
			Text: strings.Repeat("x", 100), CompressedText: "TINY",
		})
	}
	src := &memSource{snap: snap}
	pull := func() Payload {
		t.Helper()
		p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	pull()
	entry := eng.entries[keyOf(t, win, snap, conn)]
	if len(entry.derivedRowIDs) == 0 {
		t.Fatal("fixture placed no compressed row")
	}
	placed, verbatim := "", snap.Rows[len(snap.Rows)-1].ID
	for id := range entry.derivedRowIDs {
		placed = id
	}
	for _, change := range []Change{
		{Kind: ChangeSummary, RefID: verbatim}, {Kind: ChangeCompression, RefID: verbatim}, {Kind: ChangePartyFlow},
		{Kind: ChangeCompression, RefID: placed, AtRebuild: true}, // compressed again
	} {
		change.ChatID = "chat1"
		eng.ApplyChange(ctx, change)
		if pull().Rebuilt {
			t.Fatalf("%s rebuilt the entry", change.Kind)
		}
	}
	for _, kind := range []ChangeKind{ChangeSummary, ChangeCompression} {
		eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: kind, RefID: placed})
		if !pull().Rebuilt {
			t.Fatalf("%s for placed text kept the entry", kind)
		}
	}
}

// Compressed text arrives whenever a model gets to it. A first arrival must not
// cost a prefix that was already sent; the next rebuild uses it.
func TestLateCompressedTextWaitsForNextRebuild(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	zero, compressed, verbatimShare := 0.0, 0.2, 0.3
	conn := testConn(2000)
	conn.Scroll = &ConnectionScroll{Budget: ScrollBudgetConfig{
		Mode:   "advanced",
		Shares: BudgetShares{Reserved: &zero, Verbatim: &verbatimShare, Compression: &compressed},
	}}
	src := &memSource{}
	for i := range 40 {
		src.snap.Rows = append(src.snap.Rows, Row{
			ID: fmt.Sprintf("r%02d", i), Position: i + 1, Role: "user", Text: strings.Repeat("x", 100),
		})
	}
	pull := func() Payload {
		t.Helper()
		p, err := eng.Pull(ctx, src, PullRequest{
			Window:     Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "new"}},
			Connection: conn,
		})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	first := pull()
	placed := 0
	for _, b := range first.Blocks {
		if b.Source == SourceSummaryHead {
			placed++
		}
		if b.Compressed {
			t.Fatal("fixture placed compressed text")
		}
	}
	if placed == 0 {
		t.Fatal("fixture has no summary head")
	}
	for i := range src.snap.Rows {
		src.snap.Rows[i].CompressedText = "TINY"
		eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeCompression, RefID: src.snap.Rows[i].ID})
	}
	if next := pull(); next.Rebuilt || next.PrefixHash != first.PrefixHash {
		t.Fatalf("late compressed text rebuilt=%v", next.Rebuilt)
	}
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	used := false
	for _, b := range pull().Blocks {
		used = used || b.Compressed
	}
	if !used {
		t.Fatal("the next rebuild ignored the compressed text")
	}
}

// A reply reference that moves with the story only cuts volatile turns.
func TestMainReferenceMovesWithoutRebuild(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	ctx := context.Background()
	src := &memSource{snap: richSnapshot()}
	pull := func(id string) Payload {
		t.Helper()
		p, err := eng.Pull(ctx, src, PullRequest{Window: Window{
			ChatID: "chat1", Profile: ProfilePartyPiggyback, ScopeID: "party:1",
			Main: Main{Kind: MainTurnRefs, TurnIDs: []string{id}},
		}, Connection: testConn(8192)})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	first := pull("u6")
	if len(first.Main) != 0 || first.Blocks[len(first.Blocks)-1].Source == SourceTransientTurn {
		t.Fatalf("party request must end with its instructions: %v", blockSummaries(first.Blocks))
	}
	src.snap.Rows = append(src.snap.Rows, Row{ID: "u7", Position: 7, Role: "user", Text: "row7"})
	if next := pull("u7"); next.Rebuilt || next.PrefixHash != first.PrefixHash {
		t.Fatalf("moved reference rebuilt=%v", next.Rebuilt)
	}
	if early := pull("u1"); !early.Rebuilt {
		t.Fatal("reference inside the built history must rebuild")
	}
}

func TestProfileGoldenBlockOrder(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	main := Main{Kind: MainText, Text: "new"}

	staticWant := [][2]string{
		{string(SourceCardInstruction), string(SectionStatic)},
		{string(SourceUserSupplement), string(SectionStatic)},
		{string(SourceScenarioInstruction), string(SectionStatic)},
		{string(SourceChatDefine), string(SectionStatic)},
		{string(SourcePartyCast), string(SectionStatic)},
		{string(SourceLorebookBaked), string(SectionStatic)},
	}
	scrollWant := [][2]string{
		{string(SourceCardExample), string(SectionScroll)},
		{string(SourceChatTurn), string(SectionScroll)},
		{string(SourceChatTurn), string(SectionScroll)},
	}
	volatileWant := [][2]string{
		{string(SourceChatTurn), string(SectionVolatile)},
		{string(SourceChatTurn), string(SectionVolatile)},
		{string(SourceChatTurn), string(SectionVolatile)},
		{string(SourceChatTurn), string(SectionVolatile)},
	}
	// Party and reaction calls close the history with the reply they answer.
	mainWant := [2]string{string(SourceTransientTurn), string(SectionVolatile)}
	extWant := [][2]string{{string(SourceExtensionState), string(SectionVolatile)}}
	postWant := [][2]string{
		{string(SourceCardPostInstruction), string(SectionVolatile)},
		{string(SourceScenarioPostInstruction), string(SectionVolatile)},
		{string(SourceUserPostSupplement), string(SectionVolatile)},
	}

	scene, err := eng.Pull(ctx, src, PullRequest{Window: Window{
		ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: main,
	}, Connection: conn})
	if err != nil {
		t.Fatalf("scene Pull: %v", err)
	}
	sceneWant := append(append(append(append(append([][2]string{}, staticWant...), scrollWant...),
		volatileWant...), [2]string{string(SourceActionWriter), string(SectionVolatile)}), extWant...)
	sceneWant = append(append(sceneWant, postWant...), [2]string{string(SourceFinalInstruction), string(SectionVolatile)})
	assertOrder(t, scene.Blocks, sceneWant)
	if len(scene.Main) != 1 || scene.Main[0].Text != "new" || scene.Main[0].Role != "user" {
		t.Fatalf("scene main = %+v", scene.Main)
	}
	if got := scene.Blocks[0].Text; got != "Card rules CYOA" {
		t.Fatalf("self macro = %q", got)
	}
	if got := scene.Blocks[5].Text; !strings.Contains(got, "# References") || !strings.Contains(got, "Lore text.") {
		t.Fatalf("baked lore block = %q", got)
	}

	// Party piggyback (surface party, chat-default full_round grouping).
	piggy, err := eng.Pull(ctx, src, PullRequest{Window: Window{
		ChatID: "chat1", Profile: ProfilePartyPiggyback, ScopeID: "party:group", Main: main,
	}, Connection: conn})
	if err != nil {
		t.Fatalf("piggyback Pull: %v", err)
	}
	piggyWant := append(append(append(append(append(append([][2]string{}, staticWant...), scrollWant...),
		[2]string{string(SourcePartyPrompt), string(SectionVolatile)}), // profile
		volatileWant...), mainWant, [2]string{string(SourceActionWriter), string(SectionVolatile)}), extWant...)
	piggyWant = append(piggyWant,
		[2]string{string(SourcePartyPrompt), string(SectionVolatile)}, // pre
		[2]string{string(SourcePartyPrompt), string(SectionVolatile)}, // example
		[2]string{string(SourceCharacterInfo), string(SectionVolatile)},
		[2]string{string(SourceCardPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceScenarioPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceUserPostSupplement), string(SectionVolatile)},
		[2]string{string(SourcePartyPrompt), string(SectionVolatile)}, // post
	)
	assertOrder(t, piggy.Blocks, piggyWant)

	// Party short (party_rows grouping: one group of six consecutive user rows).
	short, err := eng.Pull(ctx, src, PullRequest{Window: Window{
		ChatID: "chat1", Profile: ProfilePartyShort, ScopeID: "party:group", Main: main,
	}, Connection: conn})
	if err != nil {
		t.Fatalf("party-short Pull: %v", err)
	}
	// party_rows groups consecutive user rows together -> all rows volatile.
	shortTurns := make([][2]string, 6)
	for i := range shortTurns {
		shortTurns[i] = [2]string{string(SourceChatTurn), string(SectionVolatile)}
	}
	shortWant := [][2]string{
		{string(SourcePartyPrompt), string(SectionVolatile)}, // pre
		{string(SourcePartyPrompt), string(SectionVolatile)}, // example
		{string(SourceLorebookBaked), string(SectionStatic)},
		{string(SourcePartyPrompt), string(SectionVolatile)}, // profile
		{string(SourceCharacterInfo), string(SectionVolatile)},
	}
	shortWant = append(append(shortWant, shortTurns...), mainWant,
		[2]string{string(SourceActionWriter), string(SectionVolatile)})
	shortWant = append(shortWant, extWant...)
	shortWant = append(shortWant,
		[2]string{string(SourceCardPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceScenarioPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceUserPostSupplement), string(SectionVolatile)},
		[2]string{string(SourcePartyPrompt), string(SectionVolatile)},
	)
	assertOrder(t, short.Blocks, shortWant)

	// Universe party.
	uParty, err := eng.Pull(ctx, src, PullRequest{Window: Window{
		ChatID: "chat1", Profile: ProfileUniverseParty, ScopeID: "universe:user", Main: main,
	}, Connection: conn})
	if err != nil {
		t.Fatalf("universe-party Pull: %v", err)
	}
	uWant := append(append(append(append([][2]string{}, staticWant...), scrollWant...),
		volatileWant...), mainWant, [2]string{string(SourceActionWriter), string(SectionVolatile)})
	uWant = append(uWant, extWant...)
	uWant = append(uWant,
		[2]string{string(SourceCharacterInfo), string(SectionVolatile)},
		[2]string{string(SourcePartyReaction), string(SectionVolatile)},
		[2]string{string(SourceUniversePrompt), string(SectionVolatile)}, // pacing
		[2]string{string(SourceUniversePrompt), string(SectionVolatile)}, // post
		[2]string{string(SourceCardPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceScenarioPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceUserPostSupplement), string(SectionVolatile)},
		[2]string{string(SourceFinalInstruction), string(SectionVolatile)},
	)
	assertOrder(t, uParty.Blocks, uWant)

	// Universe short.
	uShort, err := eng.Pull(ctx, src, PullRequest{Window: Window{
		ChatID: "chat1", Profile: ProfileUniverseShort, ScopeID: "universe:user", Main: main,
	}, Connection: conn})
	if err != nil {
		t.Fatalf("universe-short Pull: %v", err)
	}
	uShortWant := [][2]string{
		{string(SourceLorebookBaked), string(SectionStatic)},
		{string(SourceCharacterInfo), string(SectionVolatile)},
		{string(SourceCardExample), string(SectionVolatile)},
	}
	uShortWant = append(append(uShortWant, shortTurns...), mainWant,
		[2]string{string(SourceActionWriter), string(SectionVolatile)})
	uShortWant = append(uShortWant, extWant...)
	uShortWant = append(uShortWant,
		[2]string{string(SourcePartyReaction), string(SectionVolatile)},
		[2]string{string(SourceUniversePrompt), string(SectionVolatile)},
		[2]string{string(SourceUniversePrompt), string(SectionVolatile)},
		[2]string{string(SourceCardPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceScenarioPostInstruction), string(SectionVolatile)},
		[2]string{string(SourceUserPostSupplement), string(SectionVolatile)},
		[2]string{string(SourceFinalInstruction), string(SectionVolatile)},
	)
	assertOrder(t, uShort.Blocks, uShortWant)

	// Image textgen.
	image, err := eng.Pull(ctx, src, PullRequest{Window: Window{
		ChatID: "chat1", Profile: ProfileImageTextgen, ScopeID: "image",
	}, Connection: conn})
	if err != nil {
		t.Fatalf("image Pull: %v", err)
	}
	imageWant := [][2]string{
		{string(SourceImagePrompt), string(SectionStatic)},
		{string(SourceImagePrompt), string(SectionStatic)},
		{string(SourceImagePrompt), string(SectionStatic)},
	}
	// Image pulls use the zero main (continue): one older scroll turn and the
	// four recent rounds plus the current user turn in the volatile tail.
	for i := 0; i < 1; i++ {
		imageWant = append(imageWant, [2]string{string(SourceChatTurn), string(SectionScroll)})
	}
	for i := 0; i < 5; i++ {
		imageWant = append(imageWant, [2]string{string(SourceChatTurn), string(SectionVolatile)})
	}
	imageWant = append(imageWant, extWant...)
	imageWant = append(imageWant,
		[2]string{string(SourceImagePrompt), string(SectionVolatile)}, // focus
		[2]string{string(SourceImagePrompt), string(SectionVolatile)}, // post
	)
	assertOrder(t, image.Blocks, imageWant)
	if got := image.Blocks[len(image.Blocks)-2].Text; got != "Image focus" {
		t.Fatalf("image focus block = %q", got)
	}
	if got := image.Blocks[len(image.Blocks)-1].Text; got != "Image post" {
		t.Fatalf("image post block = %q", got)
	}
	if got := image.Blocks[len(image.Blocks)-1].Role; got != "user" {
		t.Fatalf("image post role = %q, want user", got)
	}
	if len(image.Main) != 0 {
		t.Fatalf("image main = %+v", image.Main)
	}
}

func TestPrefixHashBoundariesAndExclusions(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	snap.ChatLore = append(snap.ChatLore, lore.Entry{
		Home: lore.HomeChat, ID: "trans", Name: "Trans", Enabled: true, TurnCount: 1,
		Description: "Transient text", Transient: true,
		Scope: defaultLoreScope(), TurnType: lore.TurnAny,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
		Fuzzy: true, WordOrder: lore.WordsAnyOrder,
	})
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "hello"}}
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("first Pull: %v", err)
	}
	firstHash := first.PrefixHash
	if firstHash == "" || first.PromptCacheKey == "" {
		t.Fatalf("missing prefix/cache key: %+v", first)
	}
	// Transient lore is excluded from the prefix hash but present in blocks.
	if !hasBlockSource(first.Blocks, SourceLorebookTransient) {
		t.Fatalf("missing transient block in %v", blockSummaries(first.Blocks))
	}

	// Volatile-only changes keep the prefix hash: transient text, post
	// instructions, action writer, extension value, main text, volatile turn text.
	mod := richSnapshot()
	mod.ChatLore = append(mod.ChatLore, lore.Entry{
		Home: lore.HomeChat, ID: "trans", Name: "Trans", Enabled: true, TurnCount: 1,
		Description: "DIFFERENT transient", Transient: true,
		Scope: defaultLoreScope(), TurnType: lore.TurnAny,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
		Fuzzy: true, WordOrder: lore.WordsAnyOrder,
	})
	mod.Card.PostInstructions[0].Text = "DIFFERENT post"
	mod.ActionWriter = "DIFFERENT actions"
	mod.Extensions.Records[0].ValueJSON = "99"
	mod.Rows[len(mod.Rows)-1].Text = "DIFFERENT last row"
	src.snap = mod
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeEdited, OldestTouched: mod.Rows[len(mod.Rows)-1].ID})
	second, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "different main"}}, Connection: conn})
	if err != nil {
		t.Fatalf("second Pull: %v", err)
	}
	if second.PrefixHash != firstHash {
		t.Fatalf("volatile change split prefix: %q vs %q", firstHash, second.PrefixHash)
	}

	// Request rule revision splits the prefix.
	mod.RequestRuleRevision = "rev2"
	src.snap = mod
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	third, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "hello"}}, Connection: conn})
	if err != nil {
		t.Fatalf("third Pull: %v", err)
	}
	if third.PrefixHash == firstHash {
		t.Fatal("request rule revision did not split prefix")
	}

	// Baked lore change splits the prefix.
	mod.RequestRuleRevision = "rev1"
	mod.ChatLore[0].Description = "CHANGED baked lore"
	src.snap = mod
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	fourth, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "hello"}}, Connection: conn})
	if err != nil {
		t.Fatalf("fourth Pull: %v", err)
	}
	if fourth.PrefixHash == firstHash {
		t.Fatal("baked lore change did not split prefix")
	}

	// Post-only scope differences keep one prefix hash across surfaces;
	// static scope differences split it and request toggles/required split it.
	scoped := richSnapshot()
	scoped.Card.PostInstructions = []Instruction{{ID: "tail", Name: "tail", Text: "Tail", DefaultToggle: true, Scope: promptscope.Set{promptscope.User}}}
	src.snap = scoped
	u, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat2", Surface: promptscope.User, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatalf("scoped user: %v", err)
	}
	univ, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat2", Surface: promptscope.Universe, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatalf("scoped universe: %v", err)
	}
	if u.PrefixHash != univ.PrefixHash || u.PromptCacheKey != univ.PromptCacheKey {
		t.Fatalf("post-only scope split prefix: %q/%q vs %q/%q", u.PrefixHash, u.PromptCacheKey, univ.PrefixHash, univ.PromptCacheKey)
	}

	scopedStatic := richSnapshot()
	scopedStatic.Card.Instructions = append(scopedStatic.Card.Instructions, Instruction{
		ID: "party", Name: "party", Text: "Party only", DefaultToggle: true,
		Scope: promptscope.Set{promptscope.Party},
	})
	src.snap = scopedStatic
	u2, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat3", Surface: promptscope.User, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatalf("static user: %v", err)
	}
	p2, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat3", Surface: promptscope.Party, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatalf("static party: %v", err)
	}
	if u2.PrefixHash != p2.PrefixHash {
		t.Fatal("an instruction only the party gets belongs in its tail")
	}
	last := p2.Blocks[len(p2.Blocks)-1]
	if at := slices.IndexFunc(p2.Blocks, func(b Block) bool { return b.Text == "Party only" }); at < 0 || p2.Blocks[at].Section != SectionVolatile {
		t.Fatalf("party instruction missing from the tail, last block %+v", last)
	}
	scopedStatic.Card.Instructions[len(scopedStatic.Card.Instructions)-1].Scope = promptscope.Set{promptscope.User}
	src.snap = scopedStatic
	u2, err = eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat4", Surface: promptscope.User, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatal(err)
	}
	p2, err = eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat4", Surface: promptscope.Party, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatal(err)
	}
	if u2.PrefixHash != p2.PrefixHash {
		t.Fatal("while members reply, everyone starts with the same text")
	}
	narrator := func(b Block) bool { return b.Name == "party" && b.Text == "Party only" }
	if at := slices.IndexFunc(u2.Blocks, narrator); at < 0 || u2.Blocks[at].Section != SectionVolatile {
		t.Fatalf("the narrator's own instruction is not in its tail: %d", at)
	}
	if slices.ContainsFunc(p2.Blocks, narrator) {
		t.Fatal("an instruction scoped away from the party reached it")
	}

	// Nobody else reads the prefix while no member replies on their own.
	for i := range scopedStatic.Party.Members {
		scopedStatic.Party.Members[i].Enabled = scopedStatic.Party.Members[i].IsUser
	}
	src.snap = scopedStatic
	alone, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat5", Surface: promptscope.User, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatal(err)
	}
	if at := slices.IndexFunc(alone.Blocks, narrator); at < 0 || alone.Blocks[at].Section != SectionStatic {
		t.Fatalf("the narrator's instruction left the cached prefix for nobody: %d", at)
	}

	// Required cannot be chat-disabled and never crosses a surface.
	req := richSnapshot()
	req.Card.Instructions = []Instruction{{
		ID: "uni", Name: "uni", Text: "Universe only", Required: true,
		Scope: promptscope.Set{promptscope.Universe},
	}}
	req.Settings.InstructionToggles = map[string]bool{"uni": false}
	src.snap = req
	userReq, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat4", Surface: promptscope.User, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatalf("required user: %v", err)
	}
	uniReq, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat4", Surface: promptscope.Universe, Profile: ProfileScene}, Connection: conn})
	if err != nil {
		t.Fatalf("required universe: %v", err)
	}
	if hasBlockText(userReq.Blocks, "Universe only") {
		t.Fatal("required scoped instruction crossed onto user surface")
	}
	if !hasBlockText(uniReq.Blocks, "Universe only") {
		t.Fatal("required instruction was chat-disabled")
	}
}

func hasBlockSource(blocks []Block, source Source) bool {
	for _, b := range blocks {
		if b.Source == source {
			return true
		}
	}
	return false
}

func hasBlockText(blocks []Block, text string) bool {
	for _, b := range blocks {
		if strings.Contains(b.Text, text) {
			return true
		}
	}
	return false
}

func TestShortAndImageHashBoundaries(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	main := Main{Kind: MainText, Text: "hello"}

	pull := func(win Window) Payload {
		t.Helper()
		p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		if err != nil {
			t.Fatalf("Pull %+v: %v", win, err)
		}
		return p
	}
	shortWin := Window{ChatID: "chat1", Profile: ProfilePartyShort, ScopeID: "party:1", Main: main}
	one := pull(shortWin)
	if one.PrefixHash == "" {
		t.Fatal("party-short prefix hash empty")
	}
	snap.PartyPrompts.Pre = "CHANGED pre"
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	two := pull(shortWin)
	if two.PrefixHash == one.PrefixHash {
		t.Fatal("party-short leading pre change kept prefix")
	}

	// Volatile turn/main/focus changes keep the short prefix.
	snap = richSnapshot()
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	base := pull(shortWin)
	baseHash := base.PrefixHash
	snap.Rows = append(snap.Rows, Row{ID: "u9", Position: 9, Role: "user", Text: "extra row"})
	snap.ActionWriter = "changed action"
	snap.Card.PostInstructions[0].Text = "changed post"
	snap.PartyPrompts.Post = "changed party post"
	src.snap = snap
	more := pull(Window{ChatID: "chat1", Profile: ProfilePartyShort, ScopeID: "party:1", Main: Main{Kind: MainText, Text: "other main"}})
	if more.PrefixHash != baseHash {
		t.Fatalf("volatile short change split prefix: %q vs %q", baseHash, more.PrefixHash)
	}

	// Image prefix: pre/style/scenario hashed; history/focus volatile.
	snap = richSnapshot()
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	imgWin := Window{ChatID: "chat1", Profile: ProfileImageTextgen, ScopeID: "image"}
	img1 := pull(imgWin)
	if img1.PrefixHash == "" {
		t.Fatal("image prefix hash empty")
	}
	snap.ImagePrompts.Focus = "another focus"
	snap.ImagePrompts.Post = "another post"
	snap.Extensions.Records[0].ValueJSON = "99"
	snap.Rows = append(snap.Rows, Row{ID: "u9", Position: 9, Role: "assistant", Text: "extra"})
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	img2 := pull(imgWin)
	if img2.PrefixHash != img1.PrefixHash {
		t.Fatalf("image volatile change split prefix: %q vs %q", img1.PrefixHash, img2.PrefixHash)
	}
	snap.ImagePrompts.Style = "another style"
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	img3 := pull(imgWin)
	if img3.PrefixHash == img1.PrefixHash {
		t.Fatal("image style change kept prefix")
	}
}

func TestCacheIdentityAndSharedPrefix(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	ctx := context.Background()
	conn := testConn(8192)

	sceneWin := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"}
	piggyWin := Window{ChatID: "chat1", Profile: ProfilePartyPiggyback, ScopeID: "party:group"}
	scene, err := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: conn})
	if err != nil {
		t.Fatalf("scene: %v", err)
	}
	piggy, err := eng.Pull(ctx, src, PullRequest{Window: piggyWin, Connection: conn})
	if err != nil {
		t.Fatalf("piggy: %v", err)
	}
	if scene.PrefixHash != piggy.PrefixHash {
		t.Fatalf("scene/piggy prefix differ: %q vs %q", scene.PrefixHash, piggy.PrefixHash)
	}
	if scene.PromptCacheKey == "" || scene.PromptCacheKey != piggy.PromptCacheKey {
		t.Fatalf("same prefix did not share cache key: %q vs %q", scene.PromptCacheKey, piggy.PromptCacheKey)
	}
	// Response ids are per entry, never shared across profiles/surfaces.
	sceneKey := keyOf(t, sceneWin, snap, conn)
	piggyKey := keyOf(t, piggyWin, snap, conn)
	eng.RecordResponse(sceneKey, "resp-scene")
	eng.RecordResponse(piggyKey, "resp-piggy")
	scene2, _ := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: conn})
	piggy2, _ := eng.Pull(ctx, src, PullRequest{Window: piggyWin, Connection: conn})
	if scene2.PreviousResponseID != "resp-scene" || piggy2.PreviousResponseID != "resp-piggy" {
		t.Fatalf("response ids crossed entries: scene=%q piggy=%q", scene2.PreviousResponseID, piggy2.PreviousResponseID)
	}

	// Provider identity string isolates cache keys; connection row id does not.
	connB := conn
	connB.ID = "conn-2"
	connB.ProviderIdentity = "prov-b"
	otherModel, err := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: connB})
	if err != nil {
		t.Fatalf("other model: %v", err)
	}
	if otherModel.PromptCacheKey == scene.PromptCacheKey || otherModel.PromptCacheKey == "" {
		t.Fatalf("model identity did not split cache key: %q", otherModel.PromptCacheKey)
	}
	// Reasoning split + revert via identity string.
	connHigh := conn
	connHigh.ProviderIdentity = "prov-high"
	connLow := conn
	connLow.ProviderIdentity = "prov-low"
	high, _ := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: connHigh})
	highWarmer, _ := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: connHigh})
	if high.PromptCacheKey != highWarmer.PromptCacheKey {
		t.Fatalf("same identity changed key: %q vs %q", high.PromptCacheKey, highWarmer.PromptCacheKey)
	}
	low, _ := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: connLow})
	if high.PromptCacheKey == low.PromptCacheKey {
		t.Fatal("reasoning identity change kept key")
	}
	reverted, _ := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: connHigh})
	if reverted.PromptCacheKey != high.PromptCacheKey {
		t.Fatalf("reverted identity did not reuse key: %q vs %q", reverted.PromptCacheKey, high.PromptCacheKey)
	}
	// Connection row id change with the same identity shares key.
	connRenamed := conn
	connRenamed.ID = "conn-renamed"
	renamed, _ := eng.Pull(ctx, src, PullRequest{Window: sceneWin, Connection: connRenamed})
	if renamed.PromptCacheKey != scene.PromptCacheKey {
		t.Fatalf("connection row id split key: %q vs %q", renamed.PromptCacheKey, scene.PromptCacheKey)
	}
	// Unresolved identity disables hints.
	unresolved := conn
	unresolved.IdentityResolved = false
	noHint, err := eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat-unres", Profile: ProfileScene, ScopeID: "main"}, Connection: unresolved})
	if err != nil {
		t.Fatalf("unresolved: %v", err)
	}
	if noHint.PromptCacheKey != "" || noHint.PreviousResponseID != "" {
		t.Fatalf("unresolved identity exposed hints: %+v", noHint)
	}
}

func TestEntryIsolationAcrossScopesAndProfiles(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()

	windows := []Window{
		{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"},
		{ChatID: "chat1", Profile: ProfilePartyShort, ScopeID: "party:1"},
		{ChatID: "chat1", Profile: ProfilePartyShort, ScopeID: "party:2"},
		{ChatID: "chat1", Profile: ProfilePartyPiggyback, ScopeID: "party:group"},
		{ChatID: "chat1", Profile: ProfileUniverseParty, ScopeID: "universe:user"},
		{ChatID: "chat1", Profile: ProfileUniverseShort, ScopeID: "universe:party:1"},
		{ChatID: "chat1", Profile: ProfileImageTextgen, ScopeID: "image"},
	}
	ids := []string{"scene", "p1", "p2", "piggy", "uni", "ushort", "image"}
	for i, win := range windows {
		if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
			t.Fatalf("pull %+v: %v", win, err)
		}
		key := keyOf(t, win, snap, conn)
		eng.RecordResponse(key, "resp-"+ids[i])
	}
	if eng.EntryCount() != len(windows) {
		t.Fatalf("entry count = %d, want %d", eng.EntryCount(), len(windows))
	}
	for i, win := range windows {
		p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		if err != nil {
			t.Fatalf("repull %+v: %v", win, err)
		}
		if p.ScopeID != win.ScopeID {
			t.Fatalf("scope id = %q, want %q", p.ScopeID, win.ScopeID)
		}
		if p.PreviousResponseID != "resp-"+ids[i] {
			t.Fatalf("entry %s response id = %q, want %q", win.ScopeID, p.PreviousResponseID, "resp-"+ids[i])
		}
	}
	eng.ForgetChat("chat1")
	if eng.EntryCount() != 0 {
		t.Fatalf("ForgetChat left %d entries", eng.EntryCount())
	}
}

func TestResponseChainGatesTTLAndHintModes(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := richSnapshot()
	src := &memSource{snap: snap}
	ctx := context.Background()
	conn := testConn(8192)
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: "hello"}}
	key := keyOf(t, win, snap, conn)
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
		t.Fatalf("first: %v", err)
	}
	eng.RecordResponse(key, "resp-1")
	p, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if p.PreviousResponseID != "resp-1" {
		t.Fatalf("response id not reused: %q", p.PreviousResponseID)
	}
	// Different main key drops the id (prefix stays).
	other := win
	other.Main = Main{Kind: MainText, Text: "different"}
	p2, _ := eng.Pull(ctx, src, PullRequest{Window: other, Connection: conn})
	if p2.PrefixHash != p.PrefixHash {
		t.Fatal("main change split prefix")
	}
	if p2.PreviousResponseID != "" {
		t.Fatalf("main key gate failed: %q", p2.PreviousResponseID)
	}

	// Disabled hint modes.
	offConn := conn
	offConn.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{
		TTLSeconds: DefaultTTLSeconds, DeathSeconds: DefaultDeathSeconds,
		PreviousResponseID: "off", PromptCacheKey: "off",
	}}
	p3, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: offConn})
	if p3.PreviousResponseID != "" || p3.PromptCacheKey != "" {
		t.Fatalf("off hints not disabled: %+v", p3)
	}
	// Auto keeps the cache key but sends no response id: every provider
	// protocol is completions-style, which does not accept one.
	autoConn := conn
	autoConn.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{
		TTLSeconds: DefaultTTLSeconds, DeathSeconds: DefaultDeathSeconds,
		PreviousResponseID: "auto", PromptCacheKey: "auto",
	}}
	pAuto, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: autoConn})
	if pAuto.PreviousResponseID != "" || pAuto.PromptCacheKey != p.PromptCacheKey {
		t.Fatalf("auto hints = %q / %q", pAuto.PreviousResponseID, pAuto.PromptCacheKey)
	}
	// An explicit on still gates by chain.
	onConn := conn
	onConn.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{
		TTLSeconds: DefaultTTLSeconds, DeathSeconds: DefaultDeathSeconds,
		PreviousResponseID: "on", PromptCacheKey: "on",
	}}
	p4, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: onConn})
	if p4.PreviousResponseID != "resp-1" || p4.PromptCacheKey == "" {
		t.Fatalf("on hints = %q / %q", p4.PreviousResponseID, p4.PromptCacheKey)
	}

	// Rebuild drops the response id.
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeSettings})
	p5, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: onConn})
	if !p5.Rebuilt || p5.PreviousResponseID != "" {
		t.Fatalf("rebuild did not drop id (rebuilt=%v id=%q)", p5.Rebuilt, p5.PreviousResponseID)
	}

	// TTL expiry drops the response id and rebuilds.
	ttlConn := conn
	ttlConn.Scroll = &ConnectionScroll{Cache: ScrollCacheConfig{
		TTLSeconds: 1, DeathSeconds: 600,
		PreviousResponseID: "on", PromptCacheKey: "auto",
	}}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: ttlConn}); err != nil {
		t.Fatalf("ttl initial: %v", err)
	}
	eng.RecordResponse(key, "resp-ttl")
	clock.Advance(500 * time.Millisecond)
	pBefore, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: ttlConn})
	if pBefore.PreviousResponseID != "resp-ttl" {
		t.Fatalf("ttl before expiry id = %q", pBefore.PreviousResponseID)
	}
	clock.Advance(1500 * time.Millisecond)
	pExpired, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: ttlConn})
	if pExpired.PreviousResponseID != "" || !pExpired.Rebuilt {
		t.Fatalf("ttl expiry id=%q rebuilt=%v", pExpired.PreviousResponseID, pExpired.Rebuilt)
	}
	// Prefix change drops the id.
	eng.RecordResponse(key, "resp-prefix")
	snap.RequestRuleRevision = "changed"
	src.snap = snap
	pChanged, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: ttlConn})
	if pChanged.PreviousResponseID != "" {
		t.Fatalf("prefix change kept id: %q", pChanged.PreviousResponseID)
	}
}

func TestRebuildPredicateClockRBTAndPending(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"}
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	if !first.Rebuilt {
		t.Fatal("initial pull was not rebuilt")
	}
	second, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if second.Rebuilt || !second.Cached {
		t.Fatalf("no-change pull did not roll append: rebuilt=%v cached=%v", second.Rebuilt, second.Cached)
	}

	// A pause keeps the prefix: only the provider's cache lifetime ends it.
	clock.Advance(2 * time.Hour)
	if paused, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil || paused.Rebuilt {
		t.Fatalf("pause: rebuilt=%v err=%v", paused.Rebuilt, err)
	}

	// RBT 1 of the connection (full_round consecutive users -> new group).
	eachTurn := testConn(8192)
	eachTurn.Scroll.Budget = ScrollBudgetConfig{Mode: "advanced", RebuildTurns: 1}
	snap = Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "a"}},
	}
	src.snap = snap
	eng.ForgetChat("chat-rbt")
	rbtWin := Window{ChatID: "chat-rbt", Profile: ProfileScene, ScopeID: "main"}
	p1, _ := eng.Pull(ctx, src, PullRequest{Window: rbtWin, Connection: eachTurn})
	if !p1.Rebuilt {
		t.Fatal("rbt initial not rebuilt")
	}
	snap.Rows = append(snap.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: "b"})
	src.snap = snap
	p2, _ := eng.Pull(ctx, src, PullRequest{Window: rbtWin, Connection: eachTurn})
	if !p2.Rebuilt {
		t.Fatal("RBT=1 new round did not rebuild")
	}

	// Pending committed tokens pushing total over MCW rebuild even when RBT is large.
	smallConn := testConn(140)
	rows := make([]Row, 0, 20)
	for i := 0; i < 20; i++ {
		rows = append(rows, Row{ID: "p" + string(rune('a'+i)), Position: i + 1, Role: "user", Text: "ab"})
	}
	snap = Snapshot{Rows: rows}
	src.snap = snap
	eng.ForgetChat("chat-pend")
	pendWin := Window{ChatID: "chat-pend", Profile: ProfileScene, ScopeID: "main"}
	base, err := eng.Pull(ctx, src, PullRequest{Window: pendWin, Connection: smallConn})
	if err != nil {
		t.Fatalf("pending base: %v", err)
	}
	if base.Rebuilt == false {
		t.Fatal("pending base not rebuilt")
	}
	for i := 20; i < 40; i++ {
		rows = append(rows, Row{ID: "p" + string(rune('a'+i)), Position: i + 1, Role: "user", Text: "cd"})
	}
	snap.Rows = rows
	src.snap = snap
	pend2, err := eng.Pull(ctx, src, PullRequest{Window: pendWin, Connection: smallConn})
	if err != nil {
		t.Fatalf("pending second: %v", err)
	}
	if !pend2.Rebuilt {
		t.Fatalf("overflow predicate did not rebuild (total=%d)", base.TotalTokens)
	}
}

func TestProfilePrefixStableAppendVoiceChangeAndPreview(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := Snapshot{
		Rows:         []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ActionWriter: "voice one",
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"}
	key := keyOf(t, win, snap, conn)
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	eng.RecordResponse(key, "resp-voice")
	snap.ActionWriter = "voice two"
	src.snap = snap
	second, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if second.PrefixHash != first.PrefixHash {
		t.Fatalf("voice change split prefix: %q vs %q", first.PrefixHash, second.PrefixHash)
	}
	if second.PreviousResponseID != "resp-voice" {
		t.Fatalf("prefix-stable append dropped id: %q", second.PreviousResponseID)
	}
	if !hasBlockText(second.Blocks, "voice two") {
		t.Fatal("voice change not reflected")
	}

	// Preview is read-only: it does not mutate entry count or stored chain,
	// and a changed preview snapshot does not leak into the real entry.
	snap.ActionWriter = "preview voice"
	src.snap = snap
	preview, err := eng.Preview(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	if !hasBlockText(preview.Blocks, "preview voice") {
		t.Fatal("preview did not compute fresh tail")
	}
	if eng.EntryCount() != 1 {
		t.Fatalf("preview changed entry count: %d", eng.EntryCount())
	}
	snap.ActionWriter = "voice two"
	src.snap = snap
	after, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if after.PreviousResponseID != "resp-voice" {
		t.Fatalf("preview mutated stored chain: %q", after.PreviousResponseID)
	}
}

func TestApplyChangeInvalidationMapping(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := Snapshot{Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}}}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"}
	key := keyOf(t, win, snap, conn)
	_, _ = eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	eng.RecordResponse(key, "resp-1")

	// Appended is a no-op: rolling append keeps state and chain.
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeAppended})
	p, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if p.Rebuilt || p.PreviousResponseID != "resp-1" {
		t.Fatalf("append change rebuilt/dropped: rebuilt=%v id=%q", p.Rebuilt, p.PreviousResponseID)
	}

	kinds := []ChangeKind{
		ChangeEdited, ChangeDeleted, ChangeReordered, ChangeSettings,
		ChangePromptbook, ChangeCharacter, ChangeProfile,
		ChangeScenario, ChangeConnection, ChangeCompression, ChangeSummary,
	}
	for _, kind := range kinds {
		eng.RecordResponse(key, "resp-1")
		eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: kind})
		got, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
		if err != nil {
			t.Fatalf("%s pull: %v", kind, err)
		}
		if !got.Rebuilt {
			t.Fatalf("%s did not trigger rebuild", kind)
		}
		if got.PreviousResponseID != "" {
			t.Fatalf("%s kept response id %q", kind, got.PreviousResponseID)
		}
		eng.RecordResponse(key, "resp-1")
	}
	// A card change rebuilds only when the instructions changed.
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeCard})
	if same, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); same.Rebuilt {
		t.Fatal("unchanged card rebuilt")
	}
	src.snap.RequestRuleRevision = "rules-2"
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeCard})
	if changed, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); !changed.Rebuilt {
		t.Fatal("changed card did not rebuild")
	}
	// Lorebook replaced is rebuild-shaped; missing chat id invalidates all
	// entries.
	eng.ApplyChange(ctx, Change{Kind: ChangeLorebook, ChatID: "chat1", Action: LorebookReplaced})
	got2, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if !got2.Rebuilt {
		t.Fatal("lorebook replaced did not rebuild")
	}
	// Connection change same identity keeps prompt cache key after rebuild.
	beforeKey := got2.PromptCacheKey
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeConnection})
	afterConn, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if afterConn.PromptCacheKey != beforeKey {
		t.Fatalf("connection scroll config changed provider cache key: %q vs %q", beforeKey, afterConn.PromptCacheKey)
	}
	if !afterConn.Rebuilt {
		t.Fatal("connection change did not rebuild entry")
	}

	// Missing chat id invalidates all open entries.
	eng.RecordResponse(key, "resp-1")
	eng.ApplyChange(ctx, Change{Kind: ChangeSettings})
	allDirty, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if !allDirty.Rebuilt {
		t.Fatal("missing chat id did not invalidate all entries")
	}
}

func TestLoreTriggersOnMessageBeingSent(t *testing.T) {
	eng := newEngineForTest(newTestClock(), func() float64 { return 0.5 })
	entry := func(id, name, keyword string, transient bool) lore.Entry {
		e := alwaysOnLore(id, name, name+" lore text")
		e.TurnCount, e.Keywords, e.Transient = 0, []string{keyword}, transient
		return e
	}
	src := &memSource{snap: Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "assistant", Text: "hello"}},
		ChatLore: []lore.Entry{
			entry("1", "Gate", "gate", false), entry("2", "Tower", "tower", false), entry("3", "Whisper", "whisper", true),
		},
	}}
	pull := func(main Main) Payload {
		t.Helper()
		p, err := eng.Pull(context.Background(), src, PullRequest{
			Window:     Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main", Main: main},
			Connection: testConn(8192),
		})
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	contains := func(blocks []Block, source Source, want string) bool {
		for _, b := range blocksBySource(blocks, source) {
			if strings.Contains(b.Text, want) {
				return true
			}
		}
		return false
	}

	// First send rebuilds: the pending text bakes its lore and appears once.
	first := pull(Main{Kind: MainText, Text: "open the gate"})
	if !first.Rebuilt || !contains(first.Blocks, SourceLorebookBaked, "Gate lore text") {
		t.Fatalf("rebuild ignored the pending message: %v", blockSummaries(first.Blocks))
	}
	seen := 0
	for _, b := range append(append([]Block{}, first.Blocks...), first.Main...) {
		seen += strings.Count(b.Text, "open the gate")
	}
	if seen != 1 {
		t.Fatalf("pending message appears %d times, want 1", seen)
	}

	// A later send appends without a new committed row and without a rebuild.
	second := pull(Main{Kind: MainText, Text: "climb the tower and whisper"})
	if second.Rebuilt || !contains(second.Blocks, SourceLorebookAppend, "Tower lore text") ||
		!contains(second.Blocks, SourceLorebookTransient, "Whisper lore text") {
		t.Fatalf("append ignored the pending message (rebuilt=%v): %v", second.Rebuilt, blockSummaries(second.Blocks))
	}
	third := pull(Main{Kind: MainText, Text: "climb the tower again"})
	if n := len(blocksBySource(third.Blocks, SourceLorebookAppend)); n != 1 {
		t.Fatalf("append blocks after repeat = %d, want 1", n)
	}
}

func TestLoreAppendLifecycleAndOrder(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	gate := lore.Entry{
		Home: lore.HomeChat, ID: "5", Name: "Gate", Enabled: true,
		Description: "The gate is sealed.",
		Scope:       defaultLoreScope(), TurnType: lore.TurnAny,
		Keywords: []string{"gate"}, Fuzzy: true, WordOrder: lore.WordsAnyOrder,
		Priority:   lore.DefaultPriority,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
	}
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{gate},
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat1", Profile: ProfileScene, ScopeID: "main"}
	key := keyOf(t, win, snap, conn)
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	if hasBlockSource(first.Blocks, SourceLorebookBaked) || hasBlockSource(first.Blocks, SourceLorebookAppend) {
		t.Fatalf("untriggered lore appeared: %v", blockSummaries(first.Blocks))
	}
	eng.RecordResponse(key, "resp-1")

	// New committed turn triggers a living append without rebuilding.
	snap.Rows = append(snap.Rows, Row{ID: "r2", Position: 2, Role: "user", Text: "the gate opens"})
	src.snap = snap
	second, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if second.Rebuilt {
		t.Fatal("lore append forced a rebuild")
	}
	appends := blocksBySource(second.Blocks, SourceLorebookAppend)
	if len(appends) != 1 || !strings.Contains(appends[0].Text, "The gate is sealed.") {
		t.Fatalf("append blocks = %+v", appends)
	}
	// An append follows the turns already sent, so the prefix is unchanged.
	if second.PrefixHash != first.PrefixHash || second.PromptCacheKey == "" || second.PromptCacheKey != first.PromptCacheKey {
		t.Fatalf("append split the prefix: hash %q -> %q, key %q -> %q", first.PrefixHash, second.PrefixHash, first.PromptCacheKey, second.PromptCacheKey)
	}
	if hasBlockSource(second.Blocks, SourceLorebookBaked) {
		t.Fatal("append also baked")
	}
	if second.PreviousResponseID != "" {
		t.Fatalf("append kept response id: %q", second.PreviousResponseID)
	}
	// Repeat pulls and another matching turn never duplicate the append.
	third, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if got := blocksBySource(third.Blocks, SourceLorebookAppend); len(got) != 1 {
		t.Fatalf("repeat duplicated append: %d", len(got))
	}
	snap.Rows = append(snap.Rows, Row{ID: "r3", Position: 3, Role: "user", Text: "gate again"})
	src.snap = snap
	fourth, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if got := blocksBySource(fourth.Blocks, SourceLorebookAppend); len(got) != 1 {
		t.Fatalf("second matching turn duplicated append: %d", len(got))
	}

	// Update appends an (Updated) directive without rebuilding static.
	updated := gate
	updated.Description = "The gate is open now."
	snap.ChatLore = []lore.Entry{updated}
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeLorebook, RefID: "5", Action: LorebookUpdated})
	fifth, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if fifth.Rebuilt {
		t.Fatal("lore update rebuilt")
	}
	got := blocksBySource(fifth.Blocks, SourceLorebookAppend)
	if len(got) != 2 || !strings.Contains(got[1].Text, "(Updated) The gate is open now.") {
		t.Fatalf("update append = %+v", got)
	}

	// Deleting an entry whose text was sent rebuilds, so no copy stays.
	snap.ChatLore = nil
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat1", Kind: ChangeLorebook, RefID: "5", Action: LorebookDeleted})
	sixth, _ := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if !sixth.Rebuilt {
		t.Fatal("delete of an appended entry did not rebuild")
	}
	if got := blocksBySource(sixth.Blocks, SourceLorebookAppend); len(got) != 0 {
		t.Fatalf("append survived delete: %+v", got)
	}

	// Baked delete/disable forces rebuild; baked edit appends an update.
	snap = Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{alwaysOnLore("7", "World", "Magic is rare.")},
	}
	src.snap = snap
	eng.ForgetChat("chat-lore2")
	win2 := Window{ChatID: "chat-lore2", Profile: ProfileScene, ScopeID: "main"}
	b1, err := eng.Pull(ctx, src, PullRequest{Window: win2, Connection: conn})
	if err != nil {
		t.Fatalf("baked1: %v", err)
	}
	if baked := blocksBySource(b1.Blocks, SourceLorebookBaked); len(baked) != 1 {
		t.Fatalf("baked blocks = %+v", baked)
	}
	edited := alwaysOnLore("7", "World", "Magic is common.")
	snap.ChatLore = []lore.Entry{edited}
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat-lore2", Kind: ChangeLorebook, RefID: "7", Action: LorebookUpdated})
	b2, _ := eng.Pull(ctx, src, PullRequest{Window: win2, Connection: conn})
	if b2.Rebuilt {
		t.Fatal("baked edit rebuilt")
	}
	if baked := blocksBySource(b2.Blocks, SourceLorebookBaked); len(baked) != 1 || !strings.Contains(baked[0].Text, "Magic is rare.") {
		t.Fatalf("static baked changed on edit: %+v", baked)
	}
	if app := blocksBySource(b2.Blocks, SourceLorebookAppend); len(app) != 1 || !strings.Contains(app[0].Text, "(Updated) Magic is common.") {
		t.Fatalf("baked edit update = %+v", app)
	}
	snap.ChatLore = nil
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat-lore2", Kind: ChangeLorebook, RefID: "7", Action: LorebookDeleted})
	b3, _ := eng.Pull(ctx, src, PullRequest{Window: win2, Connection: conn})
	if !b3.Rebuilt {
		t.Fatal("baked delete did not rebuild")
	}
	if baked := blocksBySource(b3.Blocks, SourceLorebookBaked); len(baked) != 0 {
		t.Fatalf("baked survived delete: %+v", baked)
	}
}

func TestChatLoreAppendOrderStable(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	entries := []lore.Entry{
		alwaysOnLore("10", "Ten", "Ten text."),
		alwaysOnLore("2", "Two", "Two text."),
	}
	for i := range entries {
		entries[i].TurnCount, entries[i].Keywords = 1, nil
	}
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: entries,
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat-ord", Profile: ProfileScene, ScopeID: "main"}
	if _, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn}); err != nil {
		t.Fatalf("first: %v", err)
	}
	// Edit both entries in reverse notification order; pending updates must
	// append in ascending reference id order (2 then 10).
	entries[0].Description = "Ten changed."
	entries[1].Description = "Two changed."
	snap.ChatLore = entries
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: "chat-ord", Kind: ChangeLorebook, RefID: "10", Action: LorebookUpdated})
	eng.ApplyChange(ctx, Change{ChatID: "chat-ord", Kind: ChangeLorebook, RefID: "2", Action: LorebookUpdated})
	p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	app := blocksBySource(p.Blocks, SourceLorebookAppend)
	if len(app) != 2 {
		t.Fatalf("updates = %+v", app)
	}
	if !strings.Contains(app[0].Text, "Two changed.") || !strings.Contains(app[1].Text, "Ten changed.") {
		t.Fatalf("update order = %q then %q", app[0].Text, app[1].Text)
	}
}

func blocksBySource(blocks []Block, source Source) []Block {
	var out []Block
	for _, b := range blocks {
		if b.Source == source {
			out = append(out, b)
		}
	}
	return out
}

func TestTransientRerollsEachPull(t *testing.T) {
	clock := newTestClock()
	rolls := []float64{0.1, 0.9}
	i := 0
	eng := newEngineForTest(clock, func() float64 {
		v := rolls[i%len(rolls)]
		i++
		return v
	})
	prob := 50.0
	entry := lore.Entry{
		Home: lore.HomeChat, ID: "prob", Name: "Weather", Enabled: true,
		Description: "A storm is rolling in.", Transient: true,
		Probability: prob, ProbabilitySet: true,
		Priority: lore.DefaultPriority,
		Scope:    defaultLoreScope(), TurnType: lore.TurnAny,
		MatchTurns: lore.DefaultMatchTurns, MatchTokenWindow: lore.DefaultMatchTokenWindow,
		Fuzzy: true, WordOrder: lore.WordsAnyOrder,
	}
	snap := Snapshot{
		Rows:     []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		ChatLore: []lore.Entry{entry},
	}
	src := &memSource{snap: snap}
	conn := testConn(8192)
	ctx := context.Background()
	win := Window{ChatID: "chat-trans", Profile: ProfileScene, ScopeID: "main"}
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("first: %v", err)
	}
	if got := blocksBySource(first.Blocks, SourceLorebookTransient); len(got) != 1 {
		t.Fatalf("transient first = %+v", got)
	}
	second, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("second: %v", err)
	}
	if got := blocksBySource(second.Blocks, SourceLorebookTransient); len(got) != 0 {
		t.Fatalf("transient did not reroll away: %+v", got)
	}
}

func TestExtensionContributorVolatileAndTrimmed(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	snap := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		Extensions: &ExtensionSnapshot{
			Definitions: []ExtensionDefinition{
				{ExtUID: "high", Name: "High", Enabled: true, BudgetPriority: 0,
					Surfaces: promptscope.All()},
				{ExtUID: "low", Name: "Low", Enabled: true, BudgetPriority: 10,
					Surfaces: promptscope.All()},
				{ExtUID: "off", Name: "Off", Enabled: false},
				{ExtUID: "party", Name: "PartyOnly", Enabled: true,
					Surfaces: promptscope.Set{promptscope.Party}},
			},
			Records: []ExtensionRecord{
				{ExtUID: "high", Namespace: "s", Entry: "a", ValueJSON: strings.Repeat("H", 300)},
				{ExtUID: "low", Namespace: "s", Entry: "b", ValueJSON: strings.Repeat("L", 300)},
				{ExtUID: "off", Namespace: "s", Entry: "c", ValueJSON: "ignored"},
				{ExtUID: "party", Namespace: "s", Entry: "d", ValueJSON: "partyrec"},
			},
		},
	}
	src := &memSource{snap: snap}
	conn := testConn(400)
	ctx := context.Background()
	win := Window{ChatID: "chat-ext", Profile: ProfileScene, ScopeID: "main"}
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("ext trim pull: %v", err)
	}
	ext := blocksBySource(first.Blocks, SourceExtensionState)
	if len(ext) != 1 || ext[0].Name != "high" {
		t.Fatalf("extension trim kept = %+v", ext)
	}
	if !strings.Contains(strings.Join(first.Warnings, " "), "extension state trimmed") {
		t.Fatalf("missing extension trim warning: %v", first.Warnings)
	}
	if hasBlockSource(first.Blocks, SourceExtensionState) && hasBlockText(first.Blocks, "ignored") {
		t.Fatal("disabled definition injected")
	}

	// Records update is volatile: prefix unchanged, response id preserved.
	snap2 := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "user", Text: "hello"}},
		Extensions: &ExtensionSnapshot{
			Definitions: snap.Extensions.Definitions,
			Records: []ExtensionRecord{
				{ExtUID: "high", Namespace: "s", Entry: "a", ValueJSON: "changed"},
			},
		},
	}
	src.snap = snap2
	key := keyOf(t, win, snap2, conn)
	bigConn := testConn(8192)
	base, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: bigConn})
	if err != nil {
		t.Fatalf("ext base: %v", err)
	}
	if !hasBlockText(base.Blocks, "changed") {
		t.Fatal("extension record not rendered")
	}
	eng.RecordResponse(key, "resp-ext")
	snap2.Extensions.Records[0].ValueJSON = "changed-again"
	src.snap = snap2
	next, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: bigConn})
	if err != nil {
		t.Fatalf("ext next: %v", err)
	}
	if next.PrefixHash != base.PrefixHash {
		t.Fatal("extension value change split prefix")
	}
	if next.PreviousResponseID != "resp-ext" {
		t.Fatalf("extension value change dropped response id: %q", next.PreviousResponseID)
	}
	if !hasBlockText(next.Blocks, "changed-again") {
		t.Fatal("updated extension record not registered")
	}
	if hasBlockText(next.Blocks, "partyrec") {
		t.Fatal("party-only extension surfaced on user surface")
	}
}

func TestLoreStarvationRecentTrimIgnoreBudgetAndOverage(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()

	// Lore starvation: instructions + CT + MRT leave less than the selected
	// regular lore; lore is trimmed first, with an explicit warning.
	loreEntry := alwaysOnLore("l1", "Big", strings.Repeat("l", 200))
	snap := Snapshot{
		Rows: []Row{
			{ID: "r1", Position: 1, Role: "user", Text: strings.Repeat("r", 200)},
		},
		Card: &Card{Name: "C", Instructions: []Instruction{
			{ID: "i", Name: "i", Text: strings.Repeat("i", 500), Required: true},
		}},
		ChatLore: []lore.Entry{loreEntry},
	}
	src := &memSource{snap: snap}
	conn := testConn(1000)
	win := Window{ChatID: "chat-starve", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: strings.Repeat("t", 200)}}
	p, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("starvation pull: %v", err)
	}
	if !strings.Contains(strings.Join(p.Warnings, " "), "lore trimmed to fit") {
		t.Fatalf("missing lore starvation warning: %v", p.Warnings)
	}
	if p.TotalTokens > p.MaxWindow {
		t.Fatalf("starvation total %d > window %d", p.TotalTokens, p.MaxWindow)
	}

	// Ignore-budget lore plus protected minimum exceed MCW -> hard error.
	ignoreEntry := alwaysOnLore("l1", "Pinned", strings.Repeat("l", 200))
	ignoreEntry.IgnoreBudget = true
	snap.ChatLore = []lore.Entry{ignoreEntry}
	src.snap = snap
	eng.ForgetChat("chat-ignore")
	_, err = eng.Pull(ctx, src, PullRequest{Window: Window{ChatID: "chat-ignore", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: strings.Repeat("t", 200)}}, Connection: conn})
	if err == nil || !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ignore-budget hard error = %v", err)
	}

	// Recent-round trimming drops at most half of the rounds and warns.
	rows := make([]Row, 0, 5)
	for i := 0; i < 5; i++ {
		rows = append(rows, Row{ID: "u" + string(rune('1'+i)), Position: i + 1, Role: "user", Text: strings.Repeat("x", 40)})
	}
	snap2 := Snapshot{Rows: rows}
	src.snap = snap2
	conn2 := testConn(150)
	win2 := Window{ChatID: "chat-rounds", Profile: ProfileScene, ScopeID: "main"}
	pRounds, err := eng.Pull(ctx, src, PullRequest{Window: win2, Connection: conn2})
	if err != nil {
		t.Fatalf("round trim pull: %v", err)
	}
	if !strings.Contains(strings.Join(pRounds.Warnings, " "), "recent verbatim turns cut") {
		t.Fatalf("missing recent trim warning: %v", pRounds.Warnings)
	}
	if pRounds.TotalTokens > pRounds.MaxWindow {
		t.Fatalf("round trim total %d > window %d", pRounds.TotalTokens, pRounds.MaxWindow)
	}

	// Overage still respects MCW: lore above its pool is trimmed to fit the
	// window and the payload stays within MCW.
	overEntry := alwaysOnLore("l1", "Big", strings.Repeat("l", 200))
	overSnap := Snapshot{
		Rows: []Row{
			{ID: "r1", Position: 1, Role: "user", Text: strings.Repeat("r", 200)},
		},
		Card: &Card{Name: "C", Instructions: []Instruction{
			{ID: "i", Name: "i", Text: strings.Repeat("i", 500), Required: true},
		}},
		ChatLore: []lore.Entry{overEntry},
		Scroll:   ScrollSettings{Lore: LoreSettings{Percent: 25, AllowOverage: true}},
	}
	src.snap = overSnap
	eng.ForgetChat("chat-over")
	overPayload, err := eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-over", Profile: ProfileScene, ScopeID: "main", Main: Main{Kind: MainText, Text: strings.Repeat("t", 200)}},
		Connection: conn,
	})
	if err != nil {
		t.Fatalf("overage pull: %v", err)
	}
	if overPayload.TotalTokens > overPayload.MaxWindow {
		t.Fatalf("overage total %d > window %d", overPayload.TotalTokens, overPayload.MaxWindow)
	}
	if !strings.Contains(strings.Join(overPayload.Warnings, " "), "lore trimmed to fit") {
		t.Fatalf("missing overage trim warning: %v", overPayload.Warnings)
	}
}

func TestZeroBucketsSuppressStoredCompressedAndSummary(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	rows := make([]Row, 0, 12)
	for i := 0; i < 12; i++ {
		rows = append(rows, Row{
			ID: "r" + string(rune('a'+i)), Position: i + 1,
			Role: "user", Text: strings.Repeat("x", 100),
			Summary: "SUMMARY", CompressedText: "TINY",
		})
	}
	snap := Snapshot{Rows: rows}
	src := &memSource{snap: snap}
	conn := testConn(2000)
	conn.Scroll = &ConnectionScroll{Budget: ScrollBudgetConfig{Preset: "traditional"}}
	ctx := context.Background()
	p, err := eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-zero", Profile: ProfileScene, ScopeID: "main"},
		Connection: conn,
	})
	if err != nil {
		t.Fatalf("traditional pull: %v", err)
	}
	if p.Budget.Targets.Compression != 0 || p.Budget.Targets.Summary != 0 {
		t.Fatalf("traditional targets = %+v", p.Budget.Targets)
	}
	for _, b := range p.Blocks {
		if b.Compressed || strings.Contains(b.Text, "TINY") || strings.Contains(b.Text, "SUMMARY") {
			t.Fatalf("zero bucket leaked stored compressed/summary: %+v", b)
		}
	}
	for _, b := range blocksBySource(p.Blocks, SourceSummaryHead) {
		t.Fatalf("traditional emitted summary head: %+v", b)
	}
	if p.TotalTokens > p.MaxWindow {
		t.Fatalf("traditional total %d > window %d", p.TotalTokens, p.MaxWindow)
	}

	// Enabled C bucket uses compressed_text and falls back to original text
	// when compressed text is absent.
	rows2 := make([]Row, 0, 12)
	for i := 0; i < 12; i++ {
		row := Row{ID: "r" + string(rune('a'+i)), Position: i + 1, Role: "user", Text: strings.Repeat("x", 100)}
		if i%2 == 0 {
			row.CompressedText = "TINY"
		}
		rows2 = append(rows2, row)
	}
	src.snap = Snapshot{Rows: rows2}
	eng.ForgetChat("chat-cbucket")
	connC := testConn(2000)
	zero, cf, vf := 0.0, 0.2, 0.3
	connC.Scroll = &ConnectionScroll{Budget: ScrollBudgetConfig{
		Mode:   "advanced",
		Shares: BudgetShares{Reserved: &zero, Verbatim: &vf, Compression: &cf},
	}}
	pc, err := eng.Pull(ctx, src, PullRequest{
		Window:     Window{ChatID: "chat-cbucket", Profile: ProfileScene, ScopeID: "main"},
		Connection: connC,
	})
	if err != nil {
		t.Fatalf("compression bucket pull: %v", err)
	}
	if pc.Budget.Targets.Compression <= 0 {
		t.Fatalf("compression target = %d", pc.Budget.Targets.Compression)
	}
	compressedCount := 0
	originalFallback := 0
	for _, b := range pc.Blocks {
		if b.Source != SourceChatTurn || b.Section != SectionScroll {
			continue
		}
		if b.Compressed && b.Text == "TINY" {
			compressedCount++
		}
		if !b.Compressed && b.Text == strings.Repeat("x", 100) {
			originalFallback++
		}
	}
	if compressedCount == 0 {
		t.Fatal("enabled compression bucket did not use compressed_text")
	}
	if originalFallback == 0 {
		t.Fatal("enabled compression bucket did not fall back to original text")
	}
}
