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
