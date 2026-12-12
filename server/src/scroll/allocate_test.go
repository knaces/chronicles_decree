package scroll

import (
	"strings"
	"testing"

	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/storage"
)

func strPtr(s string) *string { return &s }

// runeCounter counts runes — deterministic tokens for allocation tests.
type runeCounter struct{}

func (runeCounter) Count(text string) int { return len([]rune(text)) }
func (runeCounter) Encoding() string      { return "rune" }

// makeTurns builds n turns with textLen runes each and an optional summary.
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

func budgetCfg(mutate func(*defaults.Budget)) defaults.Budget {
	cfg := defaults.EnsureBudget(defaults.Budget{})
	if mutate != nil {
		mutate(&cfg)
	}
	return cfg
}

// budgetPlan resolves a continue main (no strip) for the allocation tests; the
// newest user row is the current turn.
func budgetPlan(turns []storage.ChatTurn, mode string) mainPlan {
	return resolveMain(turns, Main{Kind: MainContinue}, runeCounter{}, mode)
}

// TestAllocateBudgetBuckets pins the V/C/S fill and R headroom: the newest
// groups of the older history go to verbatim, the next older ones to
// compression, and the oldest to the summary head.
func TestAllocateBudgetBuckets(t *testing.T) {
	t.Parallel()
	turns := makeTurns(100, 100, true)
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnTokens = 100
		b.RecentRounds = 2
	})
	scrollBlocks, volatileBlocks, summaryText, report := allocateBudget(
		budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)

	// CT + MRT are volatile: the current user turn plus the last two rounds.
	if len(volatileBlocks) != 3 {
		t.Fatalf("volatile blocks = %d, want 3", len(volatileBlocks))
	}
	if report.Hard.CurrentTurn != 100 || report.Hard.Recent != 200 {
		t.Fatalf("CT/MRT = %d/%d, want 100/200", report.Hard.CurrentTurn, report.Hard.Recent)
	}
	if report.AT != 9700 {
		t.Fatalf("AT = %d, want 9700", report.AT)
	}
	if report.Targets.Reserved <= 0 {
		t.Fatalf("reserved target = %d", report.Targets.Reserved)
	}
	if report.Used.Verbatim > report.Targets.Verbatim ||
		report.Used.Compression > report.Targets.Compression ||
		report.Used.Summary > report.Targets.Summary {
		t.Fatalf("used over target: used=%+v targets=%+v", report.Used, report.Targets)
	}
	if report.Used.Verbatim == 0 || report.Used.Compression == 0 || report.Used.Summary == 0 {
		t.Fatalf("expected every bucket filled: used=%+v targets=%+v", report.Used, report.Targets)
	}
	if summaryText == "" {
		t.Fatal("summary head empty")
	}
	if scrollBlocks[0].Source != SourceSummaryHead {
		t.Fatalf("first scroll block = %s, want summary head", scrollBlocks[0].Source)
	}
	// Verbatim is the newest slice of older history, directly before MRT.
	last := scrollBlocks[len(scrollBlocks)-1]
	if last.TurnID != 97 {
		t.Fatalf("last verbatim turn = %d, want 97", last.TurnID)
	}
}

// TestAllocateBudgetTraditional pins the verbatim-only preset: no
// compressed blocks and no summary even when older turns have summaries.
func TestAllocateBudgetTraditional(t *testing.T) {
	t.Parallel()
	turns := makeTurns(100, 100, true)
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.Preset = "traditional"
		b.CurrentTurnTokens = 100
		b.RecentRounds = 2
	})
	scrollBlocks, _, summaryText, report := allocateBudget(
		budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)

	if report.Targets.Compression != 0 || report.Targets.Summary != 0 || report.SummaryOn {
		t.Fatalf("traditional targets = %+v (summaryOn=%v)", report.Targets, report.SummaryOn)
	}
	if report.Used.Compression != 0 || summaryText != "" {
		t.Fatalf("traditional used compression=%d summary=%q", report.Used.Compression, summaryText)
	}
	for _, b := range scrollBlocks {
		if b.Compressed {
			t.Fatalf("traditional payload used compressed text for turn %d", b.TurnID)
		}
	}
}

// TestAllocateBudgetBufferOnlyWithoutUserTurn pins the safety buffer: it is
// used only when no primary payload (user turn) exists yet.
func TestAllocateBudgetBufferOnlyWithoutUserTurn(t *testing.T) {
	t.Parallel()
	turns := make([]storage.ChatTurn, 0, 6)
	for i := int64(0); i < 6; i++ {
		turns = append(turns,
			storage.ChatTurn{ID: i + 1, Role: "assistant", Text: repeat("x", 100)})
	}
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnPercent = 5
		b.RecentRounds = 2
	})
	_, _, _, report := allocateBudget(budgetPlan(turns, GroupPartyRows), runeCounter{}, 10000, cfg, 0, 0, 0, 0)
	if report.Hard.CurrentTurn != 512 {
		t.Fatalf("CT = %d, want buffer 512", report.Hard.CurrentTurn)
	}
	if report.Hard.Recent != 200 {
		t.Fatalf("MRT = %d, want 200", report.Hard.Recent)
	}
}

// TestAllocateBudgetMeasuresPrimaryPayload pins that the measured user turn
// replaces the buffer instead of the buffer being added to it.
func TestAllocateBudgetMeasuresPrimaryPayload(t *testing.T) {
	t.Parallel()
	turns := makeTurns(5, 100, false)
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnTokens = 2000
		b.RecentRounds = 2
	})
	_, _, _, report := allocateBudget(budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)
	if report.Hard.CurrentTurn != 100 {
		t.Fatalf("CT = %d, want measured 100 (buffer must not be charged)", report.Hard.CurrentTurn)
	}
}

// TestAllocateBudgetCTOverage pins the primary payload being measured in full.
func TestAllocateBudgetCTOverage(t *testing.T) {
	t.Parallel()
	turns := makeTurns(5, 100, false)
	turns[len(turns)-1].Text = repeat("y", 4000)
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnPercent = 5 // 500 at 10k, clamped to 512..4000
		b.RecentRounds = 2
	})
	_, _, _, report := allocateBudget(budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)
	if report.Hard.CurrentTurn != 4000 {
		t.Fatalf("CT = %d, want 4000", report.Hard.CurrentTurn)
	}
	if report.HardError != "" {
		t.Fatalf("unexpected hard error: %s", report.HardError)
	}
}

// TestAllocateBudgetHardErrorWhenInstructAndCTOverflow pins the protected
// minimum: INSTRUCT + CT cannot fit, so the pull must fail.
func TestAllocateBudgetHardErrorWhenInstructAndCTOverflow(t *testing.T) {
	t.Parallel()
	turns := makeTurns(10, 100, false)
	cfg := budgetCfg(nil)
	_, _, _, report := allocateBudget(budgetPlan(turns, GroupFullRound), runeCounter{}, 2000, cfg, 5000, 0, 0, 0)
	if report.AT != 0 {
		t.Fatalf("AT = %d, want 0", report.AT)
	}
	if report.HardError == "" {
		t.Fatal("missing hard error for INSTRUCT + CT overflow")
	}
	if len(report.Warnings) != 0 {
		t.Fatalf("hard error should not also be a warning: %v", report.Warnings)
	}
}

// TestAllocateBudgetMRTDeficitWarns pins the non-fatal deficit path: MRT can
// push the hard blocks over MCW while INSTRUCT + CT still fit.
func TestAllocateBudgetMRTDeficitWarns(t *testing.T) {
	t.Parallel()
	turns := makeTurns(10, 100, false)
	cfg := budgetCfg(nil)
	_, _, _, report := allocateBudget(budgetPlan(turns, GroupFullRound), runeCounter{}, 1000, cfg, 600, 0, 0, 0)
	if report.HardError != "" {
		t.Fatalf("unexpected hard error: %s", report.HardError)
	}
	if report.AT != 0 {
		t.Fatalf("AT = %d, want 0", report.AT)
	}
	if len(report.Warnings) == 0 {
		t.Fatal("missing hard-requirement warning")
	}
}

// TestAllocateBudgetLoreStarvation pins that LB is subtracted last and the
// overage is charged to AT.
func TestAllocateBudgetLoreStarvation(t *testing.T) {
	t.Parallel()
	turns := makeTurns(10, 100, false)
	cfg := budgetCfg(nil)
	_, _, _, report := allocateBudget(
		budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 1000, 6000, 4000, 2000)
	if report.Hard.Lore != 6000 || report.LoreOverage != 2000 {
		t.Fatalf("LB/overage = %d/%d, want 6000/2000", report.Hard.Lore, report.LoreOverage)
	}
	// AT = 10000 - 1000 - CT - MRT - 6000; the overage is inside LB.
	if report.AT >= 10000-1000-6000 {
		t.Fatalf("AT = %d, expected CT/MRT subtraction", report.AT)
	}
}

// TestSummaryFallback pins the summary representation precedence.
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

	text, tokens := buildSummaryHead([][]storage.ChatTurn{turns}, runeCounter{}, 30000)
	if !strings.Contains(text, compressed) {
		t.Fatalf("compressed fallback missing: %q", text)
	}
	if !strings.Contains(text, repeat("x", 1000)) {
		t.Fatalf("original fallback missing: %q", text)
	}
	if tokens != len([]rune(text)) {
		t.Fatalf("summary tokens = %d, text runes = %d", tokens, len([]rune(text)))
	}
}

// TestSummaryHeadBudget pins that the summary head is bounded and skips
// entries that cannot fit instead of failing wholesale.
func TestSummaryHeadBudget(t *testing.T) {
	t.Parallel()
	turns := makeTurns(30, 100, false)
	text, tokens := buildSummaryHead([][]storage.ChatTurn{turns}, runeCounter{}, 500)
	if text == "" {
		t.Fatal("summary head empty despite candidates")
	}
	if tokens > 500 || len([]rune(text)) > 500 {
		t.Fatalf("summary head over budget: tokens=%d text=%d", tokens, len([]rune(text)))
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

// TestAllocateGroupingChangesVolatileTail pins that allocation operates on
// logical turns: party_rows splits user+main-assistant rounds, so the last
// four rounds hold fewer raw rows than full_round.
func TestAllocateGroupingChangesVolatileTail(t *testing.T) {
	t.Parallel()
	turns := make([]storage.ChatTurn, 0, 16)
	for i := int64(0); i < 8; i++ {
		turns = append(turns,
			storage.ChatTurn{ID: i*2 + 1, Role: "user", Text: "prompt"},
			storage.ChatTurn{ID: i*2 + 2, Role: "assistant", Text: "reply"},
		)
	}
	cfg := budgetCfg(func(b *defaults.Budget) { b.RecentRounds = 4 })

	_, fullVolatile, _, _ := allocateBudget(budgetPlan(turns, GroupFullRound), runeCounter{}, DefaultMaxWindow, cfg, 0, 0, 0, 0)
	if len(fullVolatile) != 10 {
		t.Fatalf("full_round volatile = %d rows, want 10 (current turn + 4 rounds)", len(fullVolatile))
	}
	_, rowVolatile, _, _ := allocateBudget(budgetPlan(turns, GroupPartyRows), runeCounter{}, DefaultMaxWindow, cfg, 0, 0, 0, 0)
	if len(rowVolatile) != 6 {
		t.Fatalf("party_rows volatile = %d rows, want 6 (current turn + following reply + 4 rounds)", len(rowVolatile))
	}
}

// TestAllocateCompressionTargetUsesCompressedSize pins the C bucket against
// the compressor's actual output: the Scroll keep rate (High/Middle/Low)
// decides how much of each group survives, and C only admits groups whose
// compressed rendering fits the remaining target. An over-target group falls
// back to the summary head instead of overflowing the bucket, so the keep rate
// and the C target can never disagree about what the prompt holds.
func TestAllocateCompressionTargetUsesCompressedSize(t *testing.T) {
	t.Parallel()
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnTokens = 100
		b.RecentRounds = 2
		zero, tiny := 0.0, 0.02
		b.Mode = "advanced"
		b.Shares.Reserved = &zero
		b.Shares.Verbatim = &zero
		b.Shares.Compression = &tiny
	})
	turns := makeTurns(40, 100, true)
	big := repeat("z", 400) // compressed, but far larger than the C target
	for i := range turns {
		turns[i].Compressed = true
		turns[i].CompressedText = &big
	}

	scrollBlocks, _, summaryText, report := allocateBudget(
		budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)
	if report.Targets.Compression <= 0 {
		t.Fatalf("compression target = %d, want a positive bucket", report.Targets.Compression)
	}
	if report.Used.Compression > report.Targets.Compression {
		t.Fatalf("used compression %d over target %d", report.Used.Compression, report.Targets.Compression)
	}
	for _, b := range scrollBlocks {
		if b.Compressed {
			t.Fatalf("over-target compressed group placed in C: %+v", b)
		}
	}
	if summaryText == "" {
		t.Fatal("expected the over-target groups in the summary head")
	}

	// A compressed rendering that fits is admitted, measured at its own size.
	fits := repeat("w", 20)
	for i := range turns {
		turns[i].CompressedText = &fits
	}
	scrollBlocks, _, _, report = allocateBudget(
		budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)
	if report.Used.Compression == 0 {
		t.Fatal("compressed groups that fit should fill C")
	}
	if report.Used.Compression > report.Targets.Compression {
		t.Fatalf("used compression %d over target %d", report.Used.Compression, report.Targets.Compression)
	}
	for _, b := range scrollBlocks {
		if b.Tokens == len([]rune(big)) {
			t.Fatalf("raw-size text leaked into the payload: %+v", b)
		}
		if b.Compressed && b.Tokens != len([]rune(fits)) {
			t.Fatalf("compressed block tokens = %d, want %d", b.Tokens, len([]rune(fits)))
		}
	}
}

// TestAllocatePrefersCompressed pins that the middle bucket uses the
// compressor output when present.
func TestAllocatePrefersCompressed(t *testing.T) {
	t.Parallel()
	turns := makeTurns(100, 100, true)
	compressed := repeat("y", 10)
	turns[60].Compressed = true
	turns[60].CompressedText = &compressed
	cfg := budgetCfg(func(b *defaults.Budget) {
		b.CurrentTurnTokens = 100
		b.RecentRounds = 2
		zero, half := 0.0, 0.5
		b.Mode = "advanced"
		b.Shares.Reserved = &zero
		b.Shares.Verbatim = &zero
		b.Shares.Compression = &half
	})

	scrollBlocks, _, _, _ := allocateBudget(
		budgetPlan(turns, GroupFullRound), runeCounter{}, 10000, cfg, 0, 0, 0, 0)
	for _, b := range scrollBlocks {
		if b.TurnID == 61 {
			if b.Tokens != 10 || !b.Compressed {
				t.Fatalf("compressed turn = %+v, want 10 tokens marked compressed", b)
			}
			return
		}
	}
	t.Fatal("compressed turn not in the compression bucket")
}
