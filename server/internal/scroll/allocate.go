package scroll

import (
	"fmt"
	"strings"
)

// historyAllocation is the pure allocation outcome for one history split.
type historyAllocation struct {
	ScrollBlocks       []Block
	VolatileBlocks     []Block
	MainBlocks         []Block
	SummaryText        string
	Report             BudgetReport
	VolatileStartIndex int
	DerivedRowIDs      map[string]bool
	CompressedRowIDs   map[string]bool
	CompressibleRowIDs map[string]bool
	RecentRoundsUsed   int
	HardInstruct       int
	HardLore           int
	MainKey            string
}

func tokensOfBlocks(blocks []Block) int {
	total := 0
	for _, b := range blocks {
		total += b.Tokens
	}
	return total
}

func groupTokensRows(group []Row, count func(string) int, useCompressed bool) int {
	total := 0
	for _, row := range group {
		text := row.Text
		if useCompressed && strings.TrimSpace(row.CompressedText) != "" {
			text = strings.TrimSpace(row.CompressedText)
		}
		total += countText(count, text)
	}
	return total
}

func groupListTokensRows(groups [][]Row, count func(string) int, useCompressed bool) int {
	total := 0
	for _, g := range groups {
		total += groupTokensRows(g, count, useCompressed)
	}
	return total
}

func flattenRowGroups(groups [][]Row) []Row {
	out := make([]Row, 0)
	for _, group := range groups {
		out = append(out, group...)
	}
	return out
}

func reverseRowGroups(groups [][]Row) {
	for i, j := 0, len(groups)-1; i < j; i, j = i+1, j-1 {
		groups[i], groups[j] = groups[j], groups[i]
	}
}

func turnRowBlock(row Row, text string, tok int, section Section, compressed bool) Block {
	return Block{
		Section: section, Source: SourceChatTurn,
		Role: row.Role, TurnID: row.ID, Member: row.Member,
		Text: text, Tokens: tok, Compressed: compressed,
	}
}

func middleRowText(row Row) (text string, compressed bool) {
	if s := strings.TrimSpace(row.CompressedText); s != "" {
		return s, true
	}
	return row.Text, false
}

// summaryRowText picks the representation used in the summary head: the
// <preplan> summary, else compressed text (only while the compression bucket is
// enabled), else the original text.
func summaryRowText(row Row, allowCompressed bool) string {
	if s := strings.TrimSpace(row.Summary); s != "" {
		return s
	}
	if allowCompressed {
		if s := strings.TrimSpace(row.CompressedText); s != "" {
			return s
		}
	}
	return strings.TrimSpace(row.Text)
}

// buildSummaryHead fills the available token budget newest-first and returns
// chronological text. Entries that cannot fit are skipped while older entries
// are still considered; the token count is measured on the final text.
func buildSummaryHead(groups [][]Row, count func(string) int, budget int, allowCompressed bool) (string, int) {
	if budget <= 0 {
		return "", 0
	}
	rows := flattenRowGroups(groups)
	if len(rows) == 0 {
		return "", 0
	}
	var chosenNewest []string
	for i := len(rows) - 1; i >= 0; i-- {
		text := summaryRowText(rows[i], allowCompressed)
		if text == "" {
			continue
		}
		trial := make([]string, 0, len(chosenNewest)+1)
		trial = append(trial, chosenNewest...)
		trial = append(trial, text)
		joined := joinChronological(trial)
		if countText(count, joined) > budget {
			continue
		}
		chosenNewest = trial
	}
	if len(chosenNewest) == 0 {
		return "", 0
	}
	final := joinChronological(chosenNewest)
	return final, countText(count, final)
}

func joinChronological(newestFirst []string) string {
	if len(newestFirst) == 0 {
		return ""
	}
	parts := make([]string, len(newestFirst))
	for i := range newestFirst {
		parts[len(newestFirst)-1-i] = newestFirst[i]
	}
	return strings.Join(parts, "\n")
}

// allocateHistory plans and fills the history buckets for one resolved main.
// Appends are not part of the rebuild allocation; they consume scroll tail
// capacity on rolling append and never re-run this split.
func allocateHistory(
	plan ResolvedMain,
	count func(string) int,
	mcw int,
	cfg ScrollBudgetConfig,
	hardInstruct int,
	hardLore int,
	loreBudget int,
	loreOverage int,
) historyAllocation {
	resolved := resolveBudgetConfig(cfg)
	groups := plan.Groups
	out := historyAllocation{
		MainBlocks:   append([]Block(nil), plan.Blocks...),
		HardInstruct: hardInstruct,
		HardLore:     hardLore,
	}

	// Current-turn buffer is a cache-build reserve only when no main/user
	// turn exists; a measured CT always wins. Explicit zero disables it.
	bufferCT := currentTurnBuffer(resolved, mcw)
	ct := bufferCT
	if plan.CT > 0 {
		ct = plan.CT
	}

	mrtEnd := plan.MRTEnd
	if mrtEnd < 0 || mrtEnd > len(groups) {
		mrtEnd = len(groups)
	}
	cfgResolved := resolved
	mrtStart := mrtEnd - cfgResolved.RecentRounds
	if mrtStart < 0 {
		mrtStart = 0
	}
	recent := groupListTokensRows(groups[mrtStart:mrtEnd], count, false)
	mainTokens := tokensOfBlocks(plan.Blocks)

	report, err := PlanBudget(BudgetInput{
		MCW:    mcw,
		Config: cfg,
		Hard: BudgetHard{
			Instructions: hardInstruct,
			CurrentTurn:  ct,
			RecentRounds: recent,
			Lore:         hardLore,
		},
	})
	out.Report = report
	out.RecentRoundsUsed = resolved.RecentRounds
	out.MainKey = Main{}.Key()
	if err != nil {
		out.Report.HardError = report.HardError
		return out
	}
	report.HardError = ""

	older := groups[:mrtStart]
	summaryGroups := [][]Row{}

	// 1. Verbatim: newest groups older than MRT.
	var verbatim [][]Row
	if report.Targets.Verbatim > 0 {
		vbTokens := 0
		for i := len(older) - 1; i >= 0; i-- {
			tok := groupTokensRows(older[i], count, false)
			if vbTokens+tok > report.Targets.Verbatim {
				break
			}
			verbatim = append(verbatim, older[i])
			vbTokens += tok
		}
		reverseRowGroups(verbatim)
	}

	// 2. Compression: next older groups, preferring compressed_text. An
	// over-target group falls back to the summary/older bucket.
	middleEnd := len(older) - len(verbatim)
	var middle [][]Row
	if report.Targets.Compression > 0 {
		middleTokens := 0
		for i := middleEnd - 1; i >= 0; i-- {
			tok := groupTokensRows(older[i], count, true)
			if middleTokens+tok > report.Targets.Compression {
				break
			}
			middle = append(middle, older[i])
			middleTokens += tok
		}
		reverseRowGroups(middle)
	}
	middleStart := middleEnd - len(middle)
	for i := 0; i < middleStart; i++ {
		summaryGroups = append(summaryGroups, older[i])
	}

	volatileGroups := groups[mrtStart:]
	volatileRows := flattenRowGroups(volatileGroups)
	countVolatile := 0
	for _, row := range volatileRows {
		countVolatile += countText(count, row.Text)
	}

	// Safety: collapse oldest verbatim/middle groups into summary candidates
	// when hard blocks plus the recent/current turns already exceed MCW.
	baseTokens := func() int {
		return hardInstruct + hardLore + countVolatile + mainTokens +
			groupListTokensRows(middle, count, true) +
			groupListTokensRows(verbatim, count, false)
	}
	total := baseTokens()
	for total > mcw {
		switch {
		case len(middle) > 0:
			summaryGroups = append(summaryGroups, middle[0])
			middle = middle[1:]
		case len(verbatim) > 0:
			summaryGroups = append(summaryGroups, verbatim[0])
			verbatim = verbatim[1:]
		default:
			report.Warnings = append(report.Warnings,
				"hard blocks plus the recent/current turns exceed MCW; history cannot be included")
			total = mcw
			break
		}
		if total <= mcw {
			break
		}
		total = baseTokens()
	}

	// 3. Summary fills the residual after reserved headroom and actual V/C.
	allowCompressedSummary := report.Targets.Compression > 0
	summaryText := ""
	summaryTokens := 0
	if report.SummaryOn && report.Targets.Summary > 0 {
		vUsed := groupListTokensRows(verbatim, count, false)
		cUsed := groupListTokensRows(middle, count, true)
		summaryBudget := report.Available - report.Targets.Reserved - vUsed - cUsed
		if summaryBudget < 0 {
			summaryBudget = 0
		}
		summaryText, summaryTokens = buildSummaryHead(summaryGroups, count, summaryBudget, allowCompressedSummary)
	}

	derived := map[string]bool{}
	compressedRows := map[string]bool{}
	scrollBlocks := make([]Block, 0, len(summaryGroups)+len(middle)+len(verbatim)+1)
	if summaryText != "" {
		for _, row := range flattenRowGroups(summaryGroups) {
			derived[row.ID] = true
			// Same choice as summaryRowText.
			if allowCompressedSummary && strings.TrimSpace(row.Summary) == "" && strings.TrimSpace(row.CompressedText) != "" {
				compressedRows[row.ID] = true
			}
		}
		scrollBlocks = append(scrollBlocks, Block{
			Section: SectionScroll, Source: SourceSummaryHead, Name: "summary",
			Role: "system", Text: summaryText, Tokens: summaryTokens,
		})
	}
	for _, group := range middle {
		for _, row := range group {
			text, compressed := middleRowText(row)
			if compressed {
				derived[row.ID] = true
				compressedRows[row.ID] = true
			}
			tok := countText(count, text)
			scrollBlocks = append(scrollBlocks, turnRowBlock(row, text, tok, SectionScroll, compressed))
		}
	}
	for _, group := range verbatim {
		for _, row := range group {
			tok := countText(count, row.Text)
			scrollBlocks = append(scrollBlocks, turnRowBlock(row, row.Text, tok, SectionScroll, false))
		}
	}

	volatileBlocks := make([]Block, 0, len(volatileRows))
	for _, row := range volatileRows {
		tok := countText(count, row.Text)
		volatileBlocks = append(volatileBlocks, turnRowBlock(row, row.Text, tok, SectionVolatile, false))
	}

	out.ScrollBlocks = scrollBlocks
	out.VolatileBlocks = volatileBlocks
	out.DerivedRowIDs = derived
	out.CompressedRowIDs = compressedRows
	// Once turns leave the verbatim part, compressed text is used for the ones
	// next to it and, as the chat grows, for the verbatim ones after them.
	if report.Targets.Compression > 0 && len(middle)+len(summaryGroups) > 0 {
		out.CompressibleRowIDs = map[string]bool{}
		for _, row := range append(flattenRowGroups(middle), flattenRowGroups(verbatim)...) {
			out.CompressibleRowIDs[row.ID] = true
		}
	}
	out.SummaryText = summaryText
	out.Report = report
	out.HardInstruct = hardInstruct
	out.HardLore = hardLore
	out.RecentRoundsUsed = cfgResolved.RecentRounds
	out.VolatileStartIndex = 0
	for i := 0; i < mrtStart && i < len(groups); i++ {
		out.VolatileStartIndex += len(groups[i])
	}
	out.Report.Used.Verbatim = groupListTokensRows(verbatim, count, false)
	out.Report.Used.Compression = groupListTokensRows(middle, count, true)
	out.Report.Used.Summary = summaryTokens
	out.Report.LoreCeiling = loreBudget
	if loreOverage > 0 {
		out.Report.Warnings = append(out.Report.Warnings, fmt.Sprintf(
			"lore is %d tokens over its budget; AT accounts for the overage", loreOverage))
	}
	return out
}

// currentTurnBuffer resolves the cache-build CT reserve used only when no
// measured current-turn/main content exists. Explicit zero percent disables it.
func currentTurnBuffer(resolved ResolvedBudget, mcw int) int {
	if resolved.CurrentTurnTokens > 0 {
		return clampInt(resolved.CurrentTurnTokens, 0, mcw)
	}
	if pct := resolved.CurrentTurnPercent; pct > 0 {
		bufferCT := clampInt(mcw*pct/100, MinCurrentTurnBuffer, MaxCurrentTurnBuffer)
		return clampInt(bufferCT, 0, mcw)
	}
	return 0
}

// currentTurnBudget is the CT hard-budget charge for one pull.
func currentTurnBudget(plan ResolvedMain, resolved ResolvedBudget, mcw int) int {
	if plan.CT > 0 {
		return plan.CT
	}
	return currentTurnBuffer(resolved, mcw)
}

// recentRoundsTokens is the uncompressed token count of the newest `rounds`
// MRT groups ending at mrtEnd (retention floor and MRT accounting share it).
func recentRoundsTokens(groups [][]Row, mrtEnd, rounds int, count func(string) int) int {
	if mrtEnd < 0 {
		mrtEnd = 0
	}
	if mrtEnd > len(groups) {
		mrtEnd = len(groups)
	}
	if rounds < 0 {
		rounds = 0
	}
	start := mrtEnd - rounds
	if start < 0 {
		start = 0
	}
	return groupListTokensRows(groups[start:mrtEnd], count, false)
}

// hardBlocksTotal is the sum of the subtractive hard components.
func hardBlocksTotal(h BudgetHard) int {
	return h.Instructions + h.CurrentTurn + h.RecentRounds + h.Lore
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
