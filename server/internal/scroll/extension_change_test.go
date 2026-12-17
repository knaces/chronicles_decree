package scroll

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/internal/promptscope"
)

func TestExtensionChangeKindNoOpAndRenderedOnNextPull(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192)
	snap := richSnapshot()
	src := &memSource{snap: snap}
	win := Window{
		ChatID: "chat-ext-change", Profile: ProfileScene, ScopeID: "main",
		Main: Main{Kind: MainText, Text: "hello"},
	}
	key := keyOf(t, win, snap, conn)
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("first pull: %v", err)
	}
	ext := blocksBySource(first.Blocks, SourceExtensionState)
	if len(ext) != 1 || !strings.Contains(ext[0].Text, "hp: 10") {
		t.Fatalf("initial extension blocks = %+v", ext)
	}
	eng.RecordResponse(key, "resp-ext")

	// ChangeExtension is an explicit no-op, with or without a chat id: it
	// never dirties entries or drops the response chain.
	eng.ApplyChange(ctx, Change{ChatID: win.ChatID, Kind: ChangeExtension, RefID: "ext1/stats/hp"})
	eng.ApplyChange(ctx, Change{Kind: ChangeExtension})

	snap.Extensions.Records[0].ValueJSON = "42"
	src.snap = snap
	next, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("second pull: %v", err)
	}
	if next.Rebuilt || !next.Cached {
		t.Fatalf("extension change invalidated entry: rebuilt=%v cached=%v", next.Rebuilt, next.Cached)
	}
	if next.PrefixHash != first.PrefixHash {
		t.Fatalf("extension change split prefix: %q vs %q", first.PrefixHash, next.PrefixHash)
	}
	if next.PreviousResponseID != "resp-ext" {
		t.Fatalf("extension change dropped response chain: %q", next.PreviousResponseID)
	}
	if !hasBlockText(next.Blocks, "hp: 42") || hasBlockText(next.Blocks, "hp: 10") {
		t.Fatalf("extension value not re-rendered on next pull: %v", blockSummaries(next.Blocks))
	}

	// Contrast: a settings change still dirties, rebuilds, and drops the chain.
	eng.ApplyChange(ctx, Change{ChatID: win.ChatID, Kind: ChangeSettings})
	rebuilt, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("third pull: %v", err)
	}
	if !rebuilt.Rebuilt || rebuilt.PreviousResponseID != "" {
		t.Fatalf("settings change did not rebuild/drop: rebuilt=%v id=%q", rebuilt.Rebuilt, rebuilt.PreviousResponseID)
	}
}

func TestImageTextgenIncludesExtensionVolatileAndKeepsPrefix(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192)
	win := Window{ChatID: "chat-img-ext", Profile: ProfileImageTextgen, ScopeID: "image"}

	snap := Snapshot{
		Rows: []Row{{ID: "r1", Position: 1, Role: "assistant", Text: "A dark hall."}},
		ImagePrompts: ImagePrompts{
			Pre: "Image pre", Style: "Image style", Scenario: "Image scenario",
			Focus: "Image focus", Post: "Image post",
		},
	}
	base, err := eng.Pull(ctx, &memSource{snap: snap}, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("image pull without extensions: %v", err)
	}
	if hasBlockSource(base.Blocks, SourceExtensionState) {
		t.Fatalf("nil extensions produced block: %v", blockSummaries(base.Blocks))
	}

	snap.Extensions = &ExtensionSnapshot{
		Definitions: []ExtensionDefinition{
			{ExtUID: "stats", Name: "Stats", Enabled: true, Surfaces: promptscope.All(),
				Namespaces: []ExtensionNamespace{{Namespace: "stats", Label: "Stats"}}},
			{ExtUID: "party-only", Name: "Party", Enabled: true,
				Surfaces: promptscope.Set{promptscope.Party}},
		},
		Records: []ExtensionRecord{
			{ExtUID: "stats", Namespace: "stats", Entry: "hp", ValueJSON: "10"},
			{ExtUID: "party-only", Namespace: "stats", Entry: "secret", ValueJSON: "hidden"},
		},
	}
	src := &memSource{snap: snap}
	eng.ApplyChange(ctx, Change{Kind: ChangeExtension, RefID: "stats/stats/hp"})
	first, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("image pull with extensions: %v", err)
	}
	if first.PrefixHash != base.PrefixHash {
		t.Fatalf("extension presence split image prefix: %q vs %q", base.PrefixHash, first.PrefixHash)
	}
	ext := blocksBySource(first.Blocks, SourceExtensionState)
	if len(ext) != 1 || !strings.Contains(ext[0].Text, "hp: 10") || hasBlockText(first.Blocks, "secret") {
		t.Fatalf("image extension blocks = %+v", ext)
	}
	lastTwo := first.Blocks[len(first.Blocks)-2:]
	if lastTwo[0].Name != "image-focus" || lastTwo[1].Name != "image-post" {
		t.Fatalf("image tail order = %+v", blockSummaries(first.Blocks))
	}
	// Extension block sits between the history turns and the focus/post tail.
	extIndex, focusIndex := -1, -1
	for i, b := range first.Blocks {
		if b.Source == SourceExtensionState {
			extIndex = i
		}
		if b.Name == "image-focus" {
			focusIndex = i
		}
	}
	if extIndex < 0 || focusIndex < 0 || extIndex >= focusIndex {
		t.Fatalf("extension not before focus: ext=%d focus=%d", extIndex, focusIndex)
	}

	// Extension value change is volatile for the image profile too.
	key := keyOf(t, win, snap, conn)
	eng.RecordResponse(key, "resp-image")
	snap.Extensions.Records[0].ValueJSON = "25"
	src.snap = snap
	eng.ApplyChange(ctx, Change{ChatID: win.ChatID, Kind: ChangeExtension, RefID: "stats/stats/hp"})
	next, err := eng.Pull(ctx, src, PullRequest{Window: win, Connection: conn})
	if err != nil {
		t.Fatalf("image pull after extension change: %v", err)
	}
	if next.Rebuilt || !next.Cached || next.PrefixHash != first.PrefixHash || next.PreviousResponseID != "resp-image" {
		t.Fatalf("image extension change invalidated entry: rebuilt=%v cached=%v prefix=%q/%q prev=%q",
			next.Rebuilt, next.Cached, next.PrefixHash, first.PrefixHash, next.PreviousResponseID)
	}
	if !hasBlockText(next.Blocks, "hp: 25") {
		t.Fatalf("image extension not re-rendered: %v", blockSummaries(next.Blocks))
	}
}

func TestExtensionRenderingDeclaredAndUndeclaredExtras(t *testing.T) {
	def := ExtensionDefinition{
		ExtUID: "ext-extra", Name: "Extra", Enabled: true,
		Namespaces: []ExtensionNamespace{
			{Namespace: "declared"},
			{Namespace: "empty"},
			{Namespace: "missing", Label: "Missing Label"},
		},
		SectionLabels: map[string]string{"declared": "Declared Label"},
	}
	records := []ExtensionRecord{
		{ExtUID: "ext-extra", Namespace: "declared", Entry: "b", ValueJSON: "1", UpdatedAt: 30},
		{ExtUID: "ext-extra", Namespace: "declared", Entry: "a", ValueJSON: "0", UpdatedAt: 10},
		{ExtUID: "ext-extra", Namespace: "declared", Entry: "b", ValueJSON: "0", UpdatedAt: 20},
		{ExtUID: "ext-extra", Namespace: "zeta", Entry: "z", ValueJSON: "2"},
		{ExtUID: "ext-extra", Namespace: "alpha", Entry: "y", ValueJSON: "3"},
		{ExtUID: "ext-extra", Namespace: "empty", Entry: "e", ValueJSON: "x"},
	}
	got := renderExtensionState(def, records)
	want := strings.Join([]string{
		"# Extra",
		"",
		"## Declared Label",
		"a: 0",
		"b: 0",
		"b: 1",
		"",
		"## empty",
		"e: x",
		"",
		"## alpha",
		"y: 3",
		"",
		"## zeta",
		"z: 2",
	}, "\n")
	if got != want {
		t.Fatalf("extension render =\n%s\nwant:\n%s", got, want)
	}
}

func TestNilExtensionsContributorOmitted(t *testing.T) {
	clock := newTestClock()
	eng := newEngineForTest(clock, func() float64 { return 0.5 })
	ctx := context.Background()
	conn := testConn(8192)

	nilSnap := richSnapshot()
	nilSnap.Extensions = nil
	nilPayload, err := eng.Pull(ctx, &memSource{snap: nilSnap}, PullRequest{
		Window:     Window{ChatID: "chat-nil-ext", Profile: ProfileScene, ScopeID: "main"},
		Connection: conn,
	})
	if err != nil {
		t.Fatalf("nil extensions pull: %v", err)
	}
	if hasBlockSource(nilPayload.Blocks, SourceExtensionState) {
		t.Fatalf("nil Extensions produced contributor block: %v", blockSummaries(nilPayload.Blocks))
	}
	if nilPayload.PrefixHash == "" {
		t.Fatal("nil extensions prefix hash empty")
	}

	withSnap := richSnapshot()
	withPayload, err := eng.Pull(ctx, &memSource{snap: withSnap}, PullRequest{
		Window:     Window{ChatID: "chat-with-ext", Profile: ProfileScene, ScopeID: "main"},
		Connection: conn,
	})
	if err != nil {
		t.Fatalf("with extensions pull: %v", err)
	}
	if !hasBlockSource(withPayload.Blocks, SourceExtensionState) {
		t.Fatalf("populated Extensions missing contributor block: %v", blockSummaries(withPayload.Blocks))
	}
	if nilPayload.PrefixHash != withPayload.PrefixHash {
		t.Fatalf("extension presence split prefix: %q vs %q", nilPayload.PrefixHash, withPayload.PrefixHash)
	}
}
