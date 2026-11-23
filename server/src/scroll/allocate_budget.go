// Budget-aware history allocation. Replaces the fixed min/max block caps with
// the plan's V/C/S bucket targets and the R append headroom.
package scroll

import (
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

// allocateBudget fills the verbatim/compression/summary buckets from the
// history, excluding the current turn (CT) and the most recent rounds (MRT),
// which become the volatile tail.
//
// hardInstruct includes all fixed prompt text (including state); hardState is
// the informational subset. hardLore is LB (actual baked + transient usage).
func allocateBudget(
	turns []storage.ChatTurn,
	counter tokenizer.Counter,
	mcw int,
	mode string,
	cfg defaults.Budget,
	hardInstruct, hardState, hardLore, loreBudget, loreOverage int,
) (scrollBlocks, volBlocks []Block, summaryText string, report BudgetReport) {
	cfg = defaults.EnsureBudget(cfg)
	groups := groupTurns(turns, mode)

	// The current turn is the newest user message. It is the primary payload
	// and is always present once the chat is running. The configured buffer is
	// only a cache-build safety reserve for an empty chat (no user turn yet).
	currentIdx := -1
	for i := len(groups) - 1; i >= 0 && currentIdx < 0; i-- {
		for _, t := range groups[i] {
			if t.Role == "user" {
				currentIdx = i
				break
			}
		}
	}
	bufferCT := cfg.CurrentTurnTokens
	if bufferCT <= 0 {
		pct := cfg.CurrentTurnPercent
		if pct <= 0 {
			pct = 5
		}
		bufferCT = clampInt(mcw*pct/100, 512, 4000)
	}
	bufferCT = clampInt(bufferCT, 0, mcw)
	ct := bufferCT
	if currentIdx >= 0 {
		// Measure the newest user row (the primary payload), not the whole
		// group: party/universe replies are volatile tail, not CT.
		for _, t := range groups[currentIdx] {
			if t.Role == "user" {
				ct = count(counter, t.Text)
			}
		}
	}
	mrtEnd := len(groups)
	if currentIdx >= 0 {
		mrtEnd = currentIdx
	}
	mrtStart := mrtEnd - cfg.RecentRounds
	if mrtStart < 0 {
		mrtStart = 0
	}
	recent := groupListTokens(groups[mrtStart:mrtEnd], counter, false)

	report = PlanBudget(mcw, cfg, BudgetHard{
		Instruct: hardInstruct, State: hardState,
		CurrentTurn: ct, Recent: recent, Lore: hardLore,
	}, loreBudget, loreOverage)
	if report.HardError != "" {
		return nil, nil, "", report
	}

	older := groups[:mrtStart]

	// 1. Verbatim: newest groups older than MRT, capped by V.
	var verbatim [][]storage.ChatTurn
	vbTokens := 0
	for i := len(older) - 1; i >= 0; i-- {
		tok := groupTokens(older[i], counter, false)
		if report.Targets.Verbatim <= 0 || vbTokens+tok > report.Targets.Verbatim {
			break
		}
		verbatim = append(verbatim, older[i])
		vbTokens += tok
	}
	reverseGroups(verbatim)

	// 2. Compression: groups directly older than V, capped by C.
	middleEnd := len(older) - len(verbatim)
	var middle [][]storage.ChatTurn
	middleTokens := 0
	for i := middleEnd - 1; i >= 0; i-- {
		tok := groupTokens(older[i], counter, true)
		if report.Targets.Compression <= 0 || middleTokens+tok > report.Targets.Compression {
			break
		}
		middle = append(middle, older[i])
		middleTokens += tok
	}
	reverseGroups(middle)
	middleStart := middleEnd - len(middle)

	summaryGroups := append([][]storage.ChatTurn{}, older[:middleStart]...)
	volatile := flattenGroups(groups[mrtStart:])

	// Safety: if hard + volatile + V + C already exceed MCW (oversized current
	// turn or MRT), collapse the oldest verbatim/middle groups into summary
	// candidates until the raw layers fit. Hard blocks are never trimmed.
	baseTokens := func() int {
		return hardInstruct + hardLore + countVolatile(volatile, counter) +
			groupListTokens(middle, counter, true) +
			groupListTokens(verbatim, counter, false)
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
			continue
		}
		total = baseTokens()
	}

	// 3. Summary fills the residual AT after reservations and actual V/C.
	summaryBudget := 0
	if report.SummaryOn {
		summaryBudget = report.AT - report.Targets.Reserved - groupListTokens(verbatim, counter, false) - groupListTokens(middle, counter, true)
		if summaryBudget < 0 {
			summaryBudget = 0
		}
		// The fixed-share residual assumes V/C are full; report what summary
		// can actually use after the real fill so the bar matches allocation.
		report.Targets.Summary = summaryBudget
	}
	summaryText, summaryTokens := buildSummaryHead(summaryGroups, counter, summaryBudget)

	scrollBlocks = make([]Block, 0, len(summaryGroups)+len(middle)+len(verbatim))
	if summaryText != "" {
		scrollBlocks = append(scrollBlocks, Block{
			Section: SectionScroll, Source: SourceSummaryHead, Name: "summary",
			Role: "system", Text: summaryText, Tokens: summaryTokens,
		})
	}
	for _, group := range middle {
		for _, t := range group {
			text := middleText(t)
			block := turnBlock(t, text, count(counter, text), SectionScroll)
			block.Compressed = turnCompressed(t)
			scrollBlocks = append(scrollBlocks, block)
		}
	}
	for _, group := range verbatim {
		for _, t := range group {
			scrollBlocks = append(scrollBlocks, turnBlock(t, t.Text, count(counter, t.Text), SectionScroll))
		}
	}

	volBlocks = make([]Block, 0, len(volatile))
	for _, t := range volatile {
		volBlocks = append(volBlocks, turnBlock(t, t.Text, count(counter, t.Text), SectionVolatile))
	}

	report.Used.Verbatim = groupListTokens(verbatim, counter, false)
	report.Used.Compression = groupListTokens(middle, counter, true)
	report.Used.Summary = summaryTokens
	return scrollBlocks, volBlocks, summaryText, report
}
