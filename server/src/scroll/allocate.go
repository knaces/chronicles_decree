package scroll

import (
	"strings"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

// Allocation thresholds (spec §2 defaults).
const (
	// volatileTurns is the verbatim tail ("Latest Verbatim chat 4 turns").
	volatileTurns = 4
	// verbatimMaxTurns / verbatimMaxTokens bound the base window.
	verbatimMaxTurns  = 8
	verbatimMaxTokens = 12000
	// verbatimFloorTokens guarantees at least 4k tokens when enough
	// history exists (floor turns = 4).
	verbatimFloorTokens = 4000
	// middleMaxTokens bounds the LLMLingua-2 middle buffer.
	middleMaxTokens = 12000
)

// Logical turn grouping modes for ScrollCache allocation.
const (
	GroupFullRound = "full_round"
	GroupPartyRows = "party_rows"
)

// BlockLimits is one allocation block's target thresholds.
type BlockLimits struct {
	MinTokens int
	MaxTokens int
	MinTurns  int
	MaxTurns  int
}

// AllocationSettings carries the verbatim and middle-buffer thresholds.
type AllocationSettings struct {
	Verbatim BlockLimits
	Middle   BlockLimits
}

// DefaultAllocationSettings is the shipped fallback when no profile block
// settings are configured.
var DefaultAllocationSettings = AllocationSettings{
	Verbatim: BlockLimits{MinTokens: 4000, MaxTokens: 12000, MinTurns: 4, MaxTurns: 8},
	Middle:   BlockLimits{MinTokens: 2000, MaxTokens: 12000, MinTurns: 8, MaxTurns: 16},
}

// groupTurns collapses chatlog rows into logical turns. In full_round
// mode a logical turn is one user prompt plus all replies until the next
// user prompt. In party_rows mode consecutive user/party rows group
// together and main/system rows form singleton groups.
func groupTurns(turns []storage.ChatTurn, mode string) [][]storage.ChatTurn {
	if len(turns) == 0 {
		return nil
	}
	var groups [][]storage.ChatTurn
	var current []storage.ChatTurn
	flush := func() {
		if len(current) > 0 {
			groups = append(groups, current)
			current = nil
		}
	}
	if mode == GroupPartyRows {
		for _, t := range turns {
			isPartyOrUser := t.Role == "user" || (t.Member != nil && *t.Member > 0)
			if isPartyOrUser {
				current = append(current, t)
			} else {
				flush()
				groups = append(groups, []storage.ChatTurn{t})
			}
		}
		flush()
		return groups
	}
	for _, t := range turns {
		if t.Role == "user" && len(current) > 0 {
			flush()
		}
		current = append(current, t)
	}
	flush()
	return groups
}

func groupTokens(group []storage.ChatTurn, counter tokenizer.Counter, compressed bool) int {
	total := 0
	for _, t := range group {
		if compressed {
			total += count(counter, middleText(t))
		} else {
			total += count(counter, t.Text)
		}
	}
	return total
}

func flattenGroups(groups [][]storage.ChatTurn) []storage.ChatTurn {
	out := make([]storage.ChatTurn, 0)
	for _, group := range groups {
		out = append(out, group...)
	}
	return out
}

// allocateTurns applies the spec allocation to the history.
//
// Returns scroll-section blocks (summary head → middle → verbatim base),
// volatile-section turn blocks (last 4), and the summary text used.
func allocateTurns(turns []storage.ChatTurn, counter tokenizer.Counter, maxWindow, rb, overhead int) ([]Block, []Block, string) {
	return allocateTurnsForFloor(turns, counter, maxWindow, rb, overhead, GroupFullRound, volatileTurns)
}

// allocateTurnsFor applies allocation over logical turns. The last four
// logical turns are volatile; verbatim/middle limits count groups, not
// raw chatlog rows.
func allocateTurnsFor(turns []storage.ChatTurn, counter tokenizer.Counter, maxWindow, rb, overhead int, mode string) ([]Block, []Block, string) {
	return allocateTurnsForFloor(turns, counter, maxWindow, rb, overhead, mode, volatileTurns)
}

// allocateTurnsForFloor is allocateTurnsFor with a configurable minimum
// history floor (scroll.min_history_turns). The floor is the number of
// newest logical turns kept verbatim even when instructions consume the
// target window.
func allocateTurnsForFloor(turns []storage.ChatTurn, counter tokenizer.Counter, maxWindow, rb, overhead int, mode string, minHistory int) ([]Block, []Block, string) {
	groups := groupTurns(turns, mode)
	n := len(groups)
	if minHistory <= 0 {
		minHistory = volatileTurns
	}
	volStart := n - minHistory
	if volStart < 0 {
		volStart = 0
	}
	older := groups[:volStart]
	volatile := flattenGroups(groups[volStart:])

	// 1. Verbatim base from the end of the older history.
	var verbatim [][]storage.ChatTurn // chronological
	vbTokens := 0
	for i := len(older) - 1; i >= 0 && len(verbatim) < verbatimMaxTurns; i-- {
		group := older[i]
		tok := groupTokens(group, counter, false)
		if vbTokens+tok > verbatimMaxTokens {
			break
		}
		verbatim = append(verbatim, group)
		vbTokens += tok
	}
	// Floor: keep pulling older groups until the 4k floor is met.
	verbatimStart := len(older) - len(verbatim)
	for i := verbatimStart - 1; i >= 0 && vbTokens < verbatimFloorTokens; i-- {
		group := older[i]
		tok := groupTokens(group, counter, false)
		if vbTokens+tok > verbatimMaxTokens {
			break
		}
		verbatim = append(verbatim, group)
		vbTokens += tok
	}
	reverseGroups(verbatim)

	// 2. Middle buffer directly older than the verbatim base.
	middleEnd := len(older) - len(verbatim) // exclusive
	var middle [][]storage.ChatTurn
	middleTokens := 0
	for i := middleEnd - 1; i >= 0 && len(middle) < rb; i-- {
		group := older[i]
		tok := groupTokens(group, counter, true)
		if middleTokens+tok > middleMaxTokens {
			break
		}
		middle = append(middle, group)
		middleTokens += tok
	}
	reverseGroups(middle)
	middleStart := middleEnd - len(middle)

	// 3. Everything older is a summary candidate.
	summaryGroups := append([][]storage.ChatTurn{}, older[:middleStart]...)

	baseTokens := func() int {
		return overhead + groupListTokens(middle, counter, true) +
			groupListTokens(verbatim, counter, false) +
			countVolatile(volatile, counter)
	}
	// Overflow collapses the oldest middle/verbatim turns into summary
	// candidates instead of dropping them outright. Keep a small slice of
	// the window for the summary head when candidates exist, so old
	// history never disappears just because the raw layers fill it.
	summaryReserve := 0
	if len(summaryGroups) > 0 {
		summaryReserve = maxWindow / 10
		if summaryReserve > 1024 {
			summaryReserve = 1024
		}
	}
	for baseTokens() > maxWindow-summaryReserve {
		switch {
		case len(middle) > 0:
			summaryGroups = append(summaryGroups, middle[0])
			middle = middle[1:]
		case len(verbatim) > 0:
			summaryGroups = append(summaryGroups, verbatim[0])
			verbatim = verbatim[1:]
		default:
			// Static/post/volatile alone exceed the window: nothing is
			// left to trim.
			maxWindow = 0
		}
		if maxWindow == 0 && len(middle) == 0 && len(verbatim) == 0 {
			break
		}
	}

	// 4. Summary head fills the remaining budget, newest first. Each turn
	// falls back to compressed text, then the original, when the preplan
	// summary is missing.
	summaryBudget := maxWindow - baseTokens()
	if summaryBudget < 0 {
		summaryBudget = 0
	}
	summaryText, summaryTokens := buildSummaryHead(summaryGroups, counter, summaryBudget)
	var blocks []Block
	if summaryText != "" {
		blocks = append(blocks, Block{
			Section: SectionScroll, Source: SourceSummaryHead, Name: "summary",
			Role: "system", Text: summaryText, Tokens: summaryTokens,
		})
	}
	for _, group := range middle {
		for _, t := range group {
			text := middleText(t)
			block := turnBlock(t, text, count(counter, text), SectionScroll)
			block.Compressed = turnCompressed(t)
			blocks = append(blocks, block)
		}
	}
	for _, group := range verbatim {
		for _, t := range group {
			blocks = append(blocks, turnBlock(t, t.Text, count(counter, t.Text), SectionScroll))
		}
	}

	volBlocks := make([]Block, 0, len(volatile))
	for _, t := range volatile {
		volBlocks = append(volBlocks, turnBlock(t, t.Text, count(counter, t.Text), SectionVolatile))
	}
	return blocks, volBlocks, summaryText
}

func reverseGroups(groups [][]storage.ChatTurn) {
	for i, j := 0, len(groups)-1; i < j; i, j = i+1, j-1 {
		groups[i], groups[j] = groups[j], groups[i]
	}
}

func groupListTokens(groups [][]storage.ChatTurn, counter tokenizer.Counter, compressed bool) int {
	total := 0
	for _, group := range groups {
		total += groupTokens(group, counter, compressed)
	}
	return total
}

func turnBlock(t storage.ChatTurn, text string, tok int, section Section) Block {
	return Block{
		Section: section, Source: SourceChatTurn,
		Role: t.Role, TurnID: t.ID, Member: t.Member,
		Text: text, Tokens: tok,
	}
}

// middleText prefers the background compressor's output.
func middleText(t storage.ChatTurn) string {
	if turnCompressed(t) {
		return *t.CompressedText
	}
	return t.Text
}

// turnCompressed reports whether the middle buffer used compressed text.
func turnCompressed(t storage.ChatTurn) bool {
	return t.Compressed && t.CompressedText != nil && *t.CompressedText != ""
}

// summaryTurnText picks the representation used in the summary head:
// the <preplan> summary, else compressed text, else the original turn.
func summaryTurnText(t storage.ChatTurn) string {
	if t.Summary != nil {
		if s := strings.TrimSpace(*t.Summary); s != "" {
			return s
		}
	}
	if turnCompressed(t) {
		if s := strings.TrimSpace(*t.CompressedText); s != "" {
			return s
		}
	}
	return strings.TrimSpace(t.Text)
}

// buildSummaryHead fills the available token budget newest-first (so the
// most recent summary survives truncation) and returns chronological text.
func buildSummaryHead(groups [][]storage.ChatTurn, counter tokenizer.Counter, budget int) (string, int) {
	if budget <= 0 {
		return "", 0
	}
	turns := flattenGroups(groups)
	if len(turns) == 0 {
		return "", 0
	}
	var chosen []string
	used := 0
	for i := len(turns) - 1; i >= 0; i-- {
		text := summaryTurnText(turns[i])
		if text == "" {
			continue
		}
		cost := count(counter, text)
		if len(chosen) > 0 {
			cost += count(counter, "\n")
		}
		if used+cost > budget {
			continue // skip entries that cannot fit; keep packing older ones
		}
		chosen = append(chosen, text)
		used += cost
	}
	if len(chosen) == 0 {
		return "", 0
	}
	for i, j := 0, len(chosen)-1; i < j; i, j = i+1, j-1 {
		chosen[i], chosen[j] = chosen[j], chosen[i]
	}
	return strings.Join(chosen, "\n"), used
}

func countVolatile(turns []storage.ChatTurn, counter tokenizer.Counter) int {
	total := 0
	for _, t := range turns {
		total += count(counter, t.Text)
	}
	return total
}

// allocateTurnsWithSettings applies the configurable block thresholds.
//
// targetWindow is the connection's target fill (min_window); maxWindow is the
// hard model limit. The allocation targets the smaller of the two and never
// exceeds maxWindow.
func allocateTurnsWithSettings(turns []storage.ChatTurn, counter tokenizer.Counter,
	targetWindow, maxWindow, rb, overhead int, mode string, minHistory int,
	settings AllocationSettings,
) ([]Block, []Block, string) {
	budget := targetWindow
	if budget <= 0 || (maxWindow > 0 && budget > maxWindow) {
		budget = maxWindow
	}
	if budget <= 0 {
		budget = DefaultMaxWindow
	}
	if settings.Verbatim.MaxTokens <= 0 {
		settings.Verbatim = DefaultAllocationSettings.Verbatim
	}
	if settings.Middle.MaxTokens <= 0 {
		settings.Middle = DefaultAllocationSettings.Middle
	}

	groups := groupTurns(turns, mode)
	n := len(groups)
	volatileCount := settings.Verbatim.MinTurns
	if minHistory > volatileCount {
		volatileCount = minHistory
	}
	if settings.Verbatim.MaxTurns > 0 && volatileCount > settings.Verbatim.MaxTurns {
		volatileCount = settings.Verbatim.MaxTurns
	}
	if volatileCount < 1 {
		volatileCount = 1
	}
	volStart := n - volatileCount
	if volStart < 0 {
		volStart = 0
	}
	older := groups[:volStart]
	volatile := flattenGroups(groups[volStart:])
	volTokens := countVolatile(volatile, counter)

	// 1. Verbatim base directly older than the volatile tail. The block max
	// covers the whole verbatim block (tail + base).
	verbatimMaxTurns := settings.Verbatim.MaxTurns - volatileCount
	if verbatimMaxTurns < 0 {
		verbatimMaxTurns = 0
	}
	verbatimTokenCap := settings.Verbatim.MaxTokens - volTokens
	if verbatimTokenCap < 0 {
		verbatimTokenCap = 0
	}
	var verbatim [][]storage.ChatTurn
	vbTokens := 0
	for i := len(older) - 1; i >= 0 && len(verbatim) < verbatimMaxTurns; i-- {
		group := older[i]
		tok := groupTokens(group, counter, false)
		if vbTokens+tok > verbatimTokenCap {
			break
		}
		verbatim = append(verbatim, group)
		vbTokens += tok
	}
	// Floor: keep pulling older groups until the block minimum is met.
	verbatimStart := len(older) - len(verbatim)
	for i := verbatimStart - 1; i >= 0 && vbTokens+volTokens < settings.Verbatim.MinTokens; i-- {
		group := older[i]
		tok := groupTokens(group, counter, false)
		if vbTokens+tok > verbatimTokenCap {
			break
		}
		verbatim = append(verbatim, group)
		vbTokens += tok
	}
	reverseGroups(verbatim)

	// 2. Middle buffer directly older than the verbatim base.
	middleMaxTurns := settings.Middle.MaxTurns
	if middleMaxTurns <= 0 {
		middleMaxTurns = rb
	}
	middleEnd := len(older) - len(verbatim)
	var middle [][]storage.ChatTurn
	middleTokens := 0
	for i := middleEnd - 1; i >= 0 && len(middle) < middleMaxTurns; i-- {
		group := older[i]
		tok := groupTokens(group, counter, true)
		if middleTokens+tok > settings.Middle.MaxTokens {
			break
		}
		middle = append(middle, group)
		middleTokens += tok
	}
	// Floor: keep pulling older groups until the middle minimum is met.
	middleStart := middleEnd - len(middle)
	for i := middleStart - 1; i >= 0 &&
		(middleTokens < settings.Middle.MinTokens || len(middle) < settings.Middle.MinTurns); i-- {
		group := older[i]
		tok := groupTokens(group, counter, true)
		if middleTokens+tok > settings.Middle.MaxTokens {
			break
		}
		middle = append(middle, group)
		middleTokens += tok
	}
	reverseGroups(middle)
	middleStart = middleEnd - len(middle)

	// 3. Everything older is a summary candidate.
	summaryGroups := append([][]storage.ChatTurn{}, older[:middleStart]...)

	baseTokens := func() int {
		return overhead + groupListTokens(middle, counter, true) +
			groupListTokens(verbatim, counter, false) +
			countVolatile(volatile, counter)
	}
	summaryReserve := 0
	if len(summaryGroups) > 0 {
		summaryReserve = budget / 10
		if summaryReserve > 1024 {
			summaryReserve = 1024
		}
	}
	for baseTokens() > budget-summaryReserve {
		switch {
		case len(middle) > 0:
			summaryGroups = append(summaryGroups, middle[0])
			middle = middle[1:]
		case len(verbatim) > 0:
			summaryGroups = append(summaryGroups, verbatim[0])
			verbatim = verbatim[1:]
		default:
			budget = 0
		}
		if budget == 0 && len(middle) == 0 && len(verbatim) == 0 {
			break
		}
	}

	summaryBudget := budget - baseTokens()
	if summaryBudget < 0 {
		summaryBudget = 0
	}
	summaryText, summaryTokens := buildSummaryHead(summaryGroups, counter, summaryBudget)
	var blocks []Block
	if summaryText != "" {
		blocks = append(blocks, Block{
			Section: SectionScroll, Source: SourceSummaryHead, Name: "summary",
			Role: "system", Text: summaryText, Tokens: summaryTokens,
		})
	}
	for _, group := range middle {
		for _, t := range group {
			text := middleText(t)
			block := turnBlock(t, text, count(counter, text), SectionScroll)
			block.Compressed = turnCompressed(t)
			blocks = append(blocks, block)
		}
	}
	for _, group := range verbatim {
		for _, t := range group {
			blocks = append(blocks, turnBlock(t, t.Text, count(counter, t.Text), SectionScroll))
		}
	}
	volBlocks := make([]Block, 0, len(volatile))
	for _, t := range volatile {
		volBlocks = append(volBlocks, turnBlock(t, t.Text, count(counter, t.Text), SectionVolatile))
	}
	return blocks, volBlocks, summaryText
}
