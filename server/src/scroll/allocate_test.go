package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/storage"
)

// TestAllocationBlockSettings pins the configurable verbatim/middle caps.
func TestAllocationBlockSettings(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 1000, false)
	settings := AllocationSettings{
		Verbatim: BlockLimits{MinTokens: 4000, MaxTokens: 5000, MinTurns: 4, MaxTurns: 6},
		Middle:   BlockLimits{MinTokens: 2000, MaxTokens: 3000, MinTurns: 2, MaxTurns: 4},
	}
	scrollBlocks, volatileBlocks, _ := allocateTurnsWithSettings(
		turns, runeCounter{}, 24000, 48000, 16, 0, GroupFullRound, 4, settings)

	if len(volatileBlocks) != 4 {
		t.Fatalf("volatile blocks = %d, want 4", len(volatileBlocks))
	}
	chatTurns := 0
	tokens := 0
	for _, b := range append(append([]Block{}, scrollBlocks...), volatileBlocks...) {
		if b.Source == SourceChatTurn {
			chatTurns++
			tokens += b.Tokens
		}
	}
	if chatTurns > 4+2+4 {
		t.Fatalf("chat-turn blocks = %d, want <= 10", chatTurns)
	}
	if tokens > 5000+3000 {
		t.Fatalf("chat-turn tokens = %d, want <= 8000", tokens)
	}
}

// TestNormalizeBlockSafeguards pins range clamping and min <= max.
func TestNormalizeBlockSafeguards(t *testing.T) {
	t.Parallel()
	got := normalizeBlock(BlockLimits{
		MinTokens: 999999, MaxTokens: -5, MinTurns: 999, MaxTurns: 0,
	}, DefaultAllocationSettings.Verbatim)
	if got.MaxTokens != DefaultAllocationSettings.Verbatim.MaxTokens {
		t.Fatalf("max tokens = %d", got.MaxTokens)
	}
	if got.MaxTurns != DefaultAllocationSettings.Verbatim.MaxTurns {
		t.Fatalf("max turns = %d", got.MaxTurns)
	}
	if got.MinTokens > got.MaxTokens || got.MinTurns > got.MaxTurns {
		t.Fatalf("min exceeds max: %+v", got)
	}
}

func strPtr(s string) *string { return &s }

// runeCounter counts runes — deterministic tokens for allocation tests.
type runeCounter struct{}

func (runeCounter) Count(text string) int { return len([]rune(text)) }
func (runeCounter) Encoding() string      { return "rune" }

// makeTurns builds n turns with textLen runes each and a summary.
func makeTurns(n, textLen int, withSummaries bool) []storage.ChatTurn {
	turns := make([]storage.ChatTurn, n)
	for i := range turns {
		t := storage.ChatTurn{
			ID:   int64(i + 1),
			Role: "user",
			Text: repeat("x", textLen),
		}
		if withSummaries {
			s := "S"
			t.Summary = &s
		}
		turns[i] = t
	}
	return turns
}

func repeat(s string, n int) string {
	out := make([]byte, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, s[0])
	}
	return string(out)
}

// TestAllocateDefaults pins the spec allocation: 4 volatile turns, 8
// verbatim base turns, 12 middle turns (12k cap), rest to summaries.
func TestAllocateDefaults(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 1000, true)
	scrollBlocks, volatileBlocks, summaryText := allocateTurns(turns, runeCounter{}, DefaultMaxWindow, DefaultRebuildTurns, 0)

	if len(volatileBlocks) != 4 {
		t.Fatalf("volatile blocks = %d, want 4", len(volatileBlocks))
	}
	// Summary head + 12 middle + 8 verbatim.
	if len(scrollBlocks) != 21 {
		t.Fatalf("scroll blocks = %d, want 21", len(scrollBlocks))
	}
	if scrollBlocks[0].Source != SourceSummaryHead {
		t.Fatalf("first scroll block = %s, want summary head", scrollBlocks[0].Source)
	}
	// Middle covers IDs 7..18, verbatim covers 19..26.
	if got := scrollBlocks[1].TurnID; got != 7 {
		t.Fatalf("first middle turn = %d, want 7", got)
	}
	if got := scrollBlocks[len(scrollBlocks)-1].TurnID; got != 26 {
		t.Fatalf("last verbatim turn = %d, want 26", got)
	}
	// 30 - 4 volatile - 8 verbatim - 12 middle = 6 summaries.
	if got := countNewlines(summaryText) + 1; got != 6 {
		t.Fatalf("summary entries = %d, want 6 (%q)", got, summaryText)
	}
}

// TestAllocateFloor pins the 4k floor pulling extra older turns.
func TestAllocateFloor(t *testing.T) {
	t.Parallel()
	// 10 turns x 100 runes: older = 6 turns = 600 tokens (below 4k).
	turns := makeTurns(10, 100, false)
	scrollBlocks, volatileBlocks, _ := allocateTurns(turns, runeCounter{}, DefaultMaxWindow, DefaultRebuildTurns, 0)
	if len(volatileBlocks) != 4 {
		t.Fatalf("volatile = %d, want 4", len(volatileBlocks))
	}
	// Verbatim floor pulls all 6 older turns; no middle/summary.
	if len(scrollBlocks) != 6 {
		t.Fatalf("scroll blocks = %d, want 6", len(scrollBlocks))
	}
}

// TestAllocateBudgetCollapsesIntoSummaries pins overflow handling:
// oldest middle turns collapse into the summary head.
func TestAllocateBudgetCollapsesIntoSummaries(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 1000, true)
	scrollBlocks, volatileBlocks, summaryText := allocateTurns(turns, runeCounter{}, 14000, DefaultRebuildTurns, 0)

	if len(volatileBlocks) != 4 {
		t.Fatalf("volatile = %d, want 4", len(volatileBlocks))
	}
	total := 0
	middle := 0
	for _, b := range scrollBlocks {
		total += b.Tokens
		if b.Source == SourceChatTurn {
			middle++
		}
	}
	total += len(volatileBlocks) * 1000
	if total > 14000 {
		t.Fatalf("total = %d, want <= 14000", total)
	}
	if middle >= 12 {
		t.Fatalf("middle not collapsed: %d", middle)
	}
	if summaryText == "" {
		t.Fatal("summary text empty after collapse")
	}
}

// TestGroupTurnsModes pins logical-turn grouping: full_round collapses
// each user prompt plus every derived reply; party_rows keeps user/party
// rows together but main/system rows are singletons.
func TestSummaryFallback(t *testing.T) {
	t.Parallel()
	if got := summaryTurnText(storage.ChatTurn{Text: "original", Summary: strPtr("summary")}); got != "summary" {
		t.Fatalf("summary precedence = %q", got)
	}
	compressed := "compressed"
	if got := summaryTurnText(storage.ChatTurn{
		Text: "original", Compressed: true, CompressedText: &compressed,
	}); got != "compressed" {
		t.Fatalf("compressed fallback = %q", got)
	}
	if got := summaryTurnText(storage.ChatTurn{Text: " original "}); got != "original" {
		t.Fatalf("original fallback = %q", got)
	}
}

// TestSummaryHeadUsesFallback pins the summary head representation when
// turns have no preplan: compressed text, then original text.
func TestSummaryHeadUsesFallback(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 1000, false)
	compressed := "compressed old turn"
	turns[2].Compressed = true
	turns[2].CompressedText = &compressed

	scrollBlocks, _, summaryText := allocateTurns(turns, runeCounter{}, DefaultMaxWindow, DefaultRebuildTurns, 0)
	if len(scrollBlocks) == 0 || scrollBlocks[0].Source != SourceSummaryHead {
		t.Fatalf("summary head missing: %+v", scrollBlocks)
	}
	if !strings.Contains(summaryText, compressed) {
		t.Fatalf("compressed fallback missing: %q", summaryText)
	}
	if !strings.Contains(summaryText, repeat("x", 1000)) {
		t.Fatalf("original fallback missing: %q", summaryText)
	}
	if scrollBlocks[0].Tokens != len([]rune(summaryText)) {
		t.Fatalf("summary tokens = %d, text runes = %d", scrollBlocks[0].Tokens, len([]rune(summaryText)))
	}
}

// TestSummaryHeadBudget pins that the summary head is bounded and keeps
// the newest candidates when the window is tight.
func TestSummaryHeadBudget(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 1000, false)
	scrollBlocks, _, summaryText := allocateTurns(turns, runeCounter{}, 20000, DefaultRebuildTurns, 0)
	total := 0
	for _, b := range scrollBlocks {
		total += b.Tokens
	}
	if total > 20000 {
		t.Fatalf("scroll tokens = %d over window", total)
	}
	if summaryText == "" {
		t.Fatal("summary head empty despite candidates")
	}
	if len([]rune(summaryText)) > 20000 {
		t.Fatalf("summary head too large: %d runes", len([]rune(summaryText)))
	}
}

func TestGroupTurnsModes(t *testing.T) {
	t.Parallel()
	member := func(id int64) *int64 { return &id }
	turns := []storage.ChatTurn{
		{ID: 1, Role: "user"},
		{ID: 2, Role: "assistant", Member: member(1)},
		{ID: 3, Role: "assistant", Member: member(2)},
		{ID: 4, Role: "assistant"},
		{ID: 5, Role: "user"},
		{ID: 6, Role: "assistant", Member: member(1)},
	}

	full := groupTurns(turns, GroupFullRound)
	if len(full) != 2 {
		t.Fatalf("full_round groups = %d, want 2", len(full))
	}
	if len(full[0]) != 4 || len(full[1]) != 2 {
		t.Fatalf("full_round sizes = %d/%d, want 4/2", len(full[0]), len(full[1]))
	}

	rows := groupTurns(turns, GroupPartyRows)
	if len(rows) != 3 {
		t.Fatalf("party_rows groups = %d, want 3", len(rows))
	}
	// The main/universe assistant row is a singleton.
	if len(rows[1]) != 1 || rows[1][0].ID != 4 {
		t.Fatalf("party_rows singleton = %+v", rows[1])
	}
}

// TestAllocateGroupingChangesVolatileTail pins that allocation operates
// on logical turns: party_rows splits user+main-assistant rounds, so the
// volatile tail holds fewer raw rows than full_round.
func TestAllocateGroupingChangesVolatileTail(t *testing.T) {
	t.Parallel()
	turns := make([]storage.ChatTurn, 0, 16)
	for i := int64(0); i < 8; i++ {
		turns = append(turns,
			storage.ChatTurn{ID: i*2 + 1, Role: "user", Text: "prompt"},
			storage.ChatTurn{ID: i*2 + 2, Role: "assistant", Text: "reply"},
		)
	}

	_, fullVolatile, _ := allocateTurnsFor(turns, runeCounter{}, DefaultMaxWindow, DefaultRebuildTurns, 0, GroupFullRound)
	if len(fullVolatile) != 8 {
		t.Fatalf("full_round volatile = %d rows, want 8", len(fullVolatile))
	}
	_, rowVolatile, _ := allocateTurnsFor(turns, runeCounter{}, DefaultMaxWindow, DefaultRebuildTurns, 0, GroupPartyRows)
	if len(rowVolatile) != 4 {
		t.Fatalf("party_rows volatile = %d rows, want 4", len(rowVolatile))
	}
}

func TestAllocatePrefersCompressed(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 1000, true)
	// Compress one middle turn (id 10) down to 10 runes.
	compressed := repeat("y", 10)
	turns[9].Compressed = true
	turns[9].CompressedText = &compressed

	scrollBlocks, _, _ := allocateTurns(turns, runeCounter{}, DefaultMaxWindow, DefaultRebuildTurns, 0)
	found := false
	for _, b := range scrollBlocks {
		if b.TurnID == 10 {
			found = true
			if b.Tokens != 10 {
				t.Fatalf("compressed turn tokens = %d, want 10", b.Tokens)
			}
		}
	}
	if !found {
		t.Fatal("compressed turn not in payload")
	}
}

func countNewlines(s string) int {
	n := 0
	for _, r := range s {
		if r == '\n' {
			n++
		}
	}
	return n
}
