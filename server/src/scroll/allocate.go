package scroll

import (
	"strings"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

// Logical turn grouping modes for ScrollCache allocation.
const (
	GroupFullRound = "full_round"
	GroupPartyRows = "party_rows"
)

// groupTurns collapses chatlog rows into logical turns. In full_round
// mode a logical turn is one user prompt plus all replies until the next
// user prompt or greeting. In party_rows mode consecutive user/party rows
// group together and main/system rows form singleton groups. A greeting row
// is a boundary in both modes: it opens its own group and never joins a
// prompt group, so it is never part of the current turn.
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
			if isGreetingRow(t) {
				flush()
				groups = append(groups, []storage.ChatTurn{t})
				continue
			}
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
		if isGreetingRow(t) {
			flush()
			groups = append(groups, []storage.ChatTurn{t})
			continue
		}
		if t.Role == "user" && len(current) > 0 {
			flush()
		}
		current = append(current, t)
	}
	flush()
	return groups
}

// isGreetingRow reports a greeting row by its stored markers. It mirrors the
// chat overlay's boundary predicate for the greeting half.
func isGreetingRow(t storage.ChatTurn) bool {
	return t.Origin == "greeting" || t.Meta.OwnerKind == "greeting"
}

// mainPlan is the resolved pull main: the history rows allocation may use,
// their grouping, the current-turn token charge, the index where MRT ends, and
// the trailing main block(s) the profile seam renders after history.
type mainPlan struct {
	history []storage.ChatTurn
	groups  [][]storage.ChatTurn
	ct      int
	mrtEnd  int
	blocks  []Block
}

// resolveMain resolves a pull's main against the already-loaded turn list; the
// scroll layer never asks chat for the main text. kinds:
//
//   - MainText: history is every row; the text is a synthetic user main after
//     history and is charged as CT.
//   - MainTurnRefs: history is the rows before the earliest referenced row; the
//     referenced rows, in caller order, are the main. A user ref is the CT; an
//     assistant ref leaves CT on the last user row before it.
//   - MainContinue: history is every row; the directive (if any) is a transient
//     user block after the tail; CT stays the newest user row.
func resolveMain(turns []storage.ChatTurn, main Main, counter tokenizer.Counter, mode string) mainPlan {
	plan := mainPlan{history: turns}
	var userRef *storage.ChatTurn
	if main.Kind == MainTurnRefs {
		refs, earliest, ok := resolveMainRefs(turns, main.TurnIDs)
		if ok {
			if earliest.Role == "user" {
				userRef = &earliest
			}
			cut := 0
			for i, t := range turns {
				if turnBefore(t, earliest) {
					cut = i + 1
				}
			}
			plan.history = turns[:cut]
			for _, t := range refs {
				block := MainBlock(t.Role, t.Text)
				if block == nil {
					continue
				}
				block.TurnID = t.ID
				block.Member = t.Member
				block.Tokens = count(counter, t.Text)
				plan.blocks = append(plan.blocks, *block)
			}
		}
	}
	plan.groups = groupTurns(plan.history, mode)
	currentIdx := lastUserGroup(plan.groups)

	switch {
	case main.Kind == MainText:
		plan.ct = count(counter, main.Text)
		// The synthetic main is the current turn; the newest history group
		// is the most recent round.
		plan.mrtEnd = len(plan.groups)
		plan.blocks = appendTextMain(plan.blocks, "user", main.Text, counter)
	case userRef != nil:
		// The referenced user boundary is the prompt; the rows before it are
		// the most recent rounds.
		plan.ct = count(counter, userRef.Text)
		plan.mrtEnd = len(plan.groups)
	default:
		plan.ct = currentTurnTokens(plan.groups, currentIdx, counter)
		plan.mrtEnd = mrtEndFor(currentIdx, plan.groups)
		if main.Kind == MainContinue {
			plan.blocks = appendTextMain(plan.blocks, "user", main.Text, counter)
		}
	}
	return plan
}

// appendTextMain appends one synthetic main block when text is non-empty.
func appendTextMain(blocks []Block, role, text string, counter tokenizer.Counter) []Block {
	block := MainBlock(role, text)
	if block == nil {
		return blocks
	}
	block.Tokens = count(counter, text)
	return append(blocks, *block)
}

// resolveMainRefs maps turn ids to rows in caller order. The earliest row by
// (position, id) is the truncation boundary.
func resolveMainRefs(turns []storage.ChatTurn, ids []int64) ([]storage.ChatTurn, storage.ChatTurn, bool) {
	if len(ids) == 0 {
		return nil, storage.ChatTurn{}, false
	}
	byID := make(map[int64]storage.ChatTurn, len(turns))
	for _, t := range turns {
		byID[t.ID] = t
	}
	refs := make([]storage.ChatTurn, 0, len(ids))
	var earliest storage.ChatTurn
	found := false
	for _, id := range ids {
		row, ok := byID[id]
		if !ok {
			continue
		}
		refs = append(refs, row)
		if !found || turnBefore(row, earliest) {
			earliest = row
			found = true
		}
	}
	return refs, earliest, found
}

// turnBefore reports whether a is ordered before b by (position, id).
func turnBefore(a, b storage.ChatTurn) bool {
	if a.Position != b.Position {
		return a.Position < b.Position
	}
	return a.ID < b.ID
}

// lastUserGroup is the newest group holding a user row (-1 when none).
func lastUserGroup(groups [][]storage.ChatTurn) int {
	for i := len(groups) - 1; i >= 0; i-- {
		for _, t := range groups[i] {
			if t.Role == "user" {
				return i
			}
		}
	}
	return -1
}

// currentTurnTokens measures the newest user row (the primary payload), not
// the whole group: party/universe replies are volatile tail, not CT.
func currentTurnTokens(groups [][]storage.ChatTurn, idx int, counter tokenizer.Counter) int {
	if idx < 0 || idx >= len(groups) {
		return 0
	}
	for _, t := range groups[idx] {
		if t.Role == "user" {
			return count(counter, t.Text)
		}
	}
	return 0
}

// mrtEndFor is the group index where MRT ends. With a current-turn group it is
// that group (CT is excluded); otherwise every group is a recent round.
func mrtEndFor(currentIdx int, groups [][]storage.ChatTurn) int {
	if currentIdx < 0 {
		return len(groups)
	}
	return currentIdx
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
