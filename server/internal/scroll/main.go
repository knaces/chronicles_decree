package scroll

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// ResolvedMain is the resolved pull main: the history rows allocation may use,
// their grouping, the current-turn token charge, the index where MRT ends in
// Groups, and the trailing main block(s) the profile seam places.
type ResolvedMain struct {
	History []Row
	Groups  [][]Row
	CT      int
	MRTEnd  int
	Blocks  []Block
}

func normalizeMainKind(kind MainKind) MainKind {
	trimmed := MainKind(strings.TrimSpace(string(kind)))
	if trimmed == "" {
		return MainContinue
	}
	return trimmed
}

// Key is the main-identity hash that gates previous_response_id reuse. It
// never feeds the prefix hash.
func (m Main) Key() string {
	h := sha256.New()
	h.Write([]byte(string(normalizeMainKind(m.Kind))))
	h.Write([]byte{0})
	h.Write([]byte(m.Text))
	h.Write([]byte{0})
	for _, id := range m.TurnIDs {
		h.Write([]byte(id))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// sameMainRefs reports whether two mains select the same committed rows and
// kind. Text is excluded: a text-only main change recomposes without rebuild.
func sameMainRefs(a, b Main) bool {
	if normalizeMainKind(a.Kind) != normalizeMainKind(b.Kind) {
		return false
	}
	if len(a.TurnIDs) != len(b.TurnIDs) {
		return false
	}
	for i := range a.TurnIDs {
		if a.TurnIDs[i] != b.TurnIDs[i] {
			return false
		}
	}
	return true
}

// MainBlock builds the one transient main block. role is the referenced row's
// role: "user" for a new message or user boundary, "assistant" for a reply or
// party reference. Empty text yields nil.
func MainBlock(role, text string) *Block {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	return &Block{
		Section: SectionVolatile, Source: SourceTransientTurn,
		Name: "main", Role: role, Text: text,
	}
}

func countText(count func(string) int, text string) int {
	if count == nil {
		return len([]rune(text))
	}
	return count(text)
}

// ResolveMain resolves a pull's main against the ordered rows.
//
//   - MainText: history is every row; the text is a synthetic user main after
//     history and is charged as CT.
//   - MainTurnRefs: history is the rows before the earliest referenced row;
//     referenced rows in caller order become the main with their roles
//     preserved. CT covers the referenced main rows plus any current-turn tail
//     groups retained after the strip.
//   - MainContinue (and empty kind): no strip; an optional directive is a
//     transient user block after the tail; CT covers the current-turn tail
//     groups (all rows in them, including assistant rows) plus the directive.
func ResolveMain(main Main, rows []Row, grouping Grouping, count func(string) int) ResolvedMain {
	kind := normalizeMainKind(main.Kind)
	rows = orderedRows(rows)
	plan := ResolvedMain{History: rows}

	if kind == MainTurnRefs {
		refs, earliestIdx, ok := resolveMainRefs(rows, main.TurnIDs)
		if ok {
			earliest := rows[earliestIdx]
			plan.History = rows[:earliestIdx]
			for _, row := range refs {
				block := MainBlock(row.Role, row.Text)
				if block == nil {
					continue
				}
				block.TurnID = row.ID
				block.Member = row.Member
				text := strings.TrimSpace(row.Text)
				block.Text = text
				block.Tokens = countText(count, text)
				plan.Blocks = append(plan.Blocks, *block)
			}
			plan.Groups = GroupRows(plan.History, grouping)
			if isUserRow(earliest) {
				plan.MRTEnd = len(plan.Groups)
				plan.CT = tokensOfBlocks(plan.Blocks)
				return plan
			}
			currentIdx := lastUserGroup(plan.Groups)
			plan.MRTEnd = mrtEndFor(currentIdx, plan.Groups)
			plan.CT = tailGroupTokens(plan.Groups, plan.MRTEnd, count) + tokensOfBlocks(plan.Blocks)
			return plan
		}
		// No valid refs: strip nothing, behave like continue without directive.
		plan.Groups = GroupRows(plan.History, grouping)
		currentIdx := lastUserGroup(plan.Groups)
		plan.MRTEnd = mrtEndFor(currentIdx, plan.Groups)
		plan.CT = tailGroupTokens(plan.Groups, plan.MRTEnd, count)
		return plan
	}

	plan.Groups = GroupRows(plan.History, grouping)
	if kind == MainText {
		plan.MRTEnd = len(plan.Groups)
		if block := MainBlock("user", main.Text); block != nil {
			block.Tokens = countText(count, block.Text)
			plan.Blocks = append(plan.Blocks, *block)
		}
		plan.CT = tokensOfBlocks(plan.Blocks)
		return plan
	}

	currentIdx := lastUserGroup(plan.Groups)
	plan.MRTEnd = mrtEndFor(currentIdx, plan.Groups)
	if kind == MainContinue || kind == "" {
		if block := MainBlock("user", main.Text); block != nil {
			block.Tokens = countText(count, block.Text)
			plan.Blocks = append(plan.Blocks, *block)
		}
	}
	plan.CT = tailGroupTokens(plan.Groups, plan.MRTEnd, count) + tokensOfBlocks(plan.Blocks)
	return plan
}

func resolveMainRefs(rows []Row, ids []string) ([]Row, int, bool) {
	if len(ids) == 0 {
		return nil, -1, false
	}
	index := make(map[string]int, len(rows))
	for i, row := range rows {
		if _, exists := index[row.ID]; !exists {
			index[row.ID] = i
		}
	}
	refs := make([]Row, 0, len(ids))
	earliestIdx := -1
	for _, id := range ids {
		idx, ok := index[id]
		if !ok {
			continue
		}
		refs = append(refs, rows[idx])
		if earliestIdx < 0 || idx < earliestIdx {
			earliestIdx = idx
		}
	}
	if len(refs) == 0 {
		return nil, -1, false
	}
	return refs, earliestIdx, true
}

func lastUserGroup(groups [][]Row) int {
	for i := len(groups) - 1; i >= 0; i-- {
		for _, row := range groups[i] {
			if isUserRow(row) {
				return i
			}
		}
	}
	return -1
}

func currentTurnTokens(groups [][]Row, idx int, count func(string) int) int {
	if idx < 0 || idx >= len(groups) {
		return 0
	}
	return groupTokensRows(groups[idx], count, false)
}

// tailGroupTokens sums every row in the volatile tail groups at and after
// from (recent/current-turn rows), so assistant/party rows in the current turn
// are charged to CT rather than slipping out of the hard budget.
func tailGroupTokens(groups [][]Row, from int, count func(string) int) int {
	if from < 0 {
		from = 0
	}
	if from >= len(groups) {
		return 0
	}
	return groupListTokensRows(groups[from:], count, false)
}

func mrtEndFor(currentIdx int, groups [][]Row) int {
	if currentIdx < 0 {
		return len(groups)
	}
	return currentIdx
}
