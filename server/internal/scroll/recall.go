package scroll

import (
	"fmt"
	"math"
	"slices"
	"strings"

	"chronicles-decree/server/internal/lore"
)

const (
	// recallPassageRunes is the size up to which neighboring paragraphs of one
	// row are searched and quoted as one passage.
	recallPassageRunes = 600
	// recallRarePassages sets how telling the shared words must be: together at
	// least as rare as one word found in this many passages. Names and habits
	// of the narration are everywhere and never reach it alone.
	recallRarePassages = 3
	// recallTopShare drops passages that score below this share of the best.
	recallTopShare = 0.5

	recallHeading = "# Earlier in this story\n\nExcerpts from turns that are no longer shown above. They are past events; where they differ from newer text, the newer text is right."
)

// recallPassage is one quotable part of a row that left the prompt.
type recallPassage struct {
	row   int // index into the history
	part  int
	text  string
	score float64
}

// recallBlock quotes the passages of history that matter for the message being
// answered and are not in the prompt, within budget tokens. The same rows and
// main give the same block. It returns nil when nothing is relevant enough.
func recallBlock(prompt []Block, plan ResolvedMain, rules RenderRules, count func(string) int, budget int) *Block {
	if budget <= 0 {
		return nil
	}
	shown := make(map[string]bool)
	summary := ""
	for _, b := range prompt {
		switch b.Source {
		case SourceChatTurn:
			shown[b.TurnID] = true
		case SourceSummaryHead:
			summary += b.Text + "\n"
		}
	}
	cutoff := slices.IndexFunc(plan.History, func(r Row) bool { return shown[r.ID] })
	if cutoff < 0 {
		cutoff = len(plan.History)
	}
	found := searchPassages(recallQuery(plan), plan.History[:cutoff])
	if len(found) == 0 {
		return nil
	}
	turns, speakers := recallLabels(plan.History[:cutoff], rules)
	render := func(chosen []recallPassage) string {
		ordered := slices.Clone(chosen)
		slices.SortFunc(ordered, func(a, b recallPassage) int {
			if a.row != b.row {
				return a.row - b.row
			}
			return a.part - b.part
		})
		var out strings.Builder
		out.WriteString(recallHeading)
		for i, p := range ordered {
			if i == 0 || ordered[i-1].row != p.row {
				fmt.Fprintf(&out, "\n\n[Turn %d, %s]\n", turns[p.row], speakers[p.row])
			} else {
				out.WriteString("\n\n")
			}
			out.WriteString(p.text)
		}
		return out.String()
	}
	var chosen []recallPassage
	block := Block{Section: SectionTransient, Source: SourceChatRecall, Name: "recall", Role: "system"}
	for _, p := range found {
		if strings.Contains(summary, p.text) {
			continue
		}
		// A passage that does not fit leaves room for a shorter one.
		text := render(append(chosen, p))
		if tokens := countText(count, text); tokens <= budget {
			chosen = append(chosen, p)
			block.Text, block.Tokens = text, tokens
		}
	}
	if len(chosen) == 0 {
		return nil
	}
	return &block
}

// recallQuery is the user message being answered, or the newest one when the
// main is something else (a continue, or the reply a party call reacts to).
// Replies are left out: their many words match old narration everywhere and
// drown the few that matter.
func recallQuery(plan ResolvedMain) string {
	message := ""
	for _, b := range plan.Blocks {
		if !b.directive && b.Role == "user" {
			message += b.Text + "\n"
		}
	}
	for i := len(plan.History) - 1; i >= 0 && strings.TrimSpace(message) == ""; i-- {
		if isUserRow(plan.History[i]) {
			message = plan.History[i].Text
		}
	}
	return message
}

// searchPassages ranks the passages of rows by BM25, best first; a tie goes to
// the newer one.
func searchPassages(message string, rows []Row) []recallPassage {
	index := make(map[string]int)
	for _, term := range lore.SearchTerms(message) {
		if _, ok := index[term]; !ok {
			index[term] = len(index)
		}
	}
	if len(index) == 0 {
		return nil
	}
	type candidate struct {
		recallPassage
		hits   map[int]int
		length int
	}
	var candidates []candidate
	docs := make([]int, len(index))
	passages, words := 0, 0
	for i, row := range rows {
		if strings.EqualFold(row.Role, "system") {
			continue
		}
		for part, text := range splitPassages(row.Text) {
			terms := lore.SearchTerms(text)
			passages++
			words += len(terms)
			hits := make(map[int]int)
			for _, term := range terms {
				if at, ok := index[term]; ok {
					hits[at]++
				}
			}
			for at := range hits {
				docs[at]++
			}
			if len(hits) > 0 {
				candidates = append(candidates, candidate{
					recallPassage: recallPassage{row: i, part: part, text: text}, hits: hits, length: len(terms),
				})
			}
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	const k, b = 1.2, 0.75
	average := float64(words) / float64(passages)
	idf := func(n int) float64 {
		return math.Log(1 + (float64(passages-n)+0.5)/(float64(n)+0.5))
	}
	floor := idf(min(recallRarePassages, 1+passages/20)) // few passages make every word look common
	var found []recallPassage
	best := 0.0
	for _, c := range candidates {
		rarity := 0.0
		for at, n := range docs {
			tf := float64(c.hits[at])
			if tf == 0 {
				continue
			}
			rarity += idf(n)
			c.score += idf(n) * tf * (k + 1) / (tf + k*(1-b+b*float64(c.length)/average))
		}
		if rarity >= floor {
			found = append(found, c.recallPassage)
			best = max(best, c.score)
		}
	}
	found = slices.DeleteFunc(found, func(p recallPassage) bool { return p.score < best*recallTopShare })
	slices.SortFunc(found, func(a, b recallPassage) int {
		switch {
		case a.score > b.score:
			return -1
		case a.score < b.score:
			return 1
		case a.row != b.row:
			return b.row - a.row
		default:
			return a.part - b.part
		}
	})
	return found
}

// splitPassages cuts a row at blank lines and joins short neighbors.
func splitPassages(text string) []string {
	var out []string
	size := 0
	for _, paragraph := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n\n") {
		paragraph = strings.TrimSpace(paragraph)
		if paragraph == "" {
			continue
		}
		n := len([]rune(paragraph))
		if len(out) > 0 && size+n <= recallPassageRunes {
			out[len(out)-1] += "\n\n" + paragraph
			size += n
			continue
		}
		out = append(out, paragraph)
		size = n
	}
	return out
}

// recallLabels names the turn and the speaker of every row. A user row or a
// greeting opens a turn, and the first turn is 0, as in the chat view.
func recallLabels(rows []Row, rules RenderRules) (turns []int, speakers []string) {
	turns, speakers = make([]int, len(rows)), make([]string, len(rows))
	opened := 0
	for i, row := range rows {
		if isUserRow(row) || isGreetingRow(row) {
			opened++
		}
		turns[i] = max(opened-1, 0)
		name := rules.Universe
		if isUserRow(row) {
			name = rules.User
		}
		if member := strings.TrimSpace(row.Member); member != "" && rules.Names[member] != "" {
			name = rules.Names[member]
		}
		if name = strings.TrimSpace(name); name == "" {
			name = row.Role
		}
		speakers[i] = name
	}
	return turns, speakers
}
