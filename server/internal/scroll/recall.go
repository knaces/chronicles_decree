package scroll

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"slices"
	"strconv"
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
)

// recallPassage is one quotable part of a row that left the prompt.
type recallPassage struct {
	row   int // index into the history
	part  int
	text  string
	score float64
}

// recallQuery is one search for old turns. Its quote is a living append like
// triggered lore: it is placed before the message it was found for, stays there
// so the turns after it keep their cache, and goes with the next rebuild.
type recallQuery struct {
	name    string // append tag; empty when recall does not apply
	message string
	at      int    // history index of the message being answered
	after   string // anchor row
	cap     int
}

// recallRequest resolves what to search for. The query is the user message
// being answered, or the newest one when the main is something else (a
// continue, or the reply a party call reacts to), so every call of a turn asks
// the same. Replies are left out: their many words match old narration
// everywhere and drown the few that matter.
func recallRequest(entry *entryState, snap Snapshot, profile ProfileKind, plan ResolvedMain) recallQuery {
	if snap.Scroll.RecallTokens <= 0 || !profileIncludesLore(profile) {
		return recallQuery{}
	}
	q := recallQuery{at: len(plan.History), cap: snap.Scroll.RecallTokens}
	for _, b := range plan.Blocks {
		if !b.directive && b.Role == "user" {
			q.message += b.Text + "\n"
		}
	}
	for q.at > 0 && strings.TrimSpace(q.message) == "" {
		q.at--
		if isUserRow(plan.History[q.at]) {
			q.message = plan.History[q.at].Text
		}
	}
	if q.message = strings.TrimSpace(q.message); q.message == "" {
		return recallQuery{}
	}
	if q.at > 0 {
		q.after = plan.History[q.at-1].ID
	}
	sum := sha256.Sum256([]byte(q.message))
	q.name = "recall:" + hex.EncodeToString(sum[:8])
	return q
}

// dropOtherRecall removes a quote found for a message that was edited or
// replaced since.
func (e *entryState) dropOtherRecall(q recallQuery) {
	if q.name == "" || q.after == "" {
		return
	}
	for _, b := range slices.Clone(e.loreAppends) {
		if b.Source == SourceChatRecall && b.Name != q.name && (b.after == q.after || b.answers == q.after) {
			e.removeLoreAppendTag(b.Name)
		}
	}
}

// addRecall appends the passages that matter for the message and are not in the
// prompt. It takes at most half the free room, so the next turns still fit
// without a rebuild.
func (e *entryState) addRecall(q recallQuery, payload Payload, plan ResolvedMain, rules RenderRules, count func(string) int) bool {
	if q.name == "" || payload.trimmed > 0 || e.hasLoreAppendTag(q.name) {
		return false
	}
	text, turns := quoteTurns(q, payload.Blocks, plan.History, rules, count, min(q.cap, (e.maxWindow-payload.TotalTokens)/2))
	if text == "" {
		return false
	}
	after := q.after
	if q.at <= e.volatileStartIndex {
		after = "" // the row before it is in the scroll section
	}
	e.addLoreAppend(Block{
		Section: SectionVolatile, Source: SourceChatRecall, Name: q.name,
		Role: "system", Text: text, Tokens: countText(count, text), after: after, answers: q.after,
	}, "Recalled turn "+strings.Join(turns, ", "), true)
	return true
}

// quoteTurns renders the best passages within budget tokens, oldest first, and
// names their turns. Distances are counted from the message the quote precedes,
// so they stay true while the chat moves on.
func quoteTurns(q recallQuery, prompt []Block, history []Row, rules RenderRules, count func(string) int, budget int) (string, []string) {
	if budget <= 0 {
		return "", nil
	}
	shown := make(map[string]bool)
	present := "" // text already in the prompt from old turns
	for _, b := range prompt {
		switch b.Source {
		case SourceChatTurn:
			shown[b.TurnID] = true
		case SourceSummaryHead, SourceChatRecall:
			present += b.Text + "\n"
		}
	}
	cutoff := slices.IndexFunc(history, func(r Row) bool { return shown[r.ID] })
	if cutoff < 0 || cutoff > q.at {
		cutoff = q.at
	}
	found := searchPassages(q.message, history[:cutoff])
	if len(found) == 0 {
		return "", nil
	}
	turns, speakers, now := recallLabels(history[:q.at], rules)
	render := func(chosen []recallPassage) string {
		ordered := slices.Clone(chosen)
		slices.SortFunc(ordered, func(a, b recallPassage) int {
			if a.row != b.row {
				return a.row - b.row
			}
			return a.part - b.part
		})
		var out strings.Builder
		fmt.Fprintf(&out, "[Reference: quotes from much earlier turns of this story, oldest first. The story is now at turn %d. "+
			"Everything quoted happened in the past and is over; time has passed since, and what newer turns say about it is right where they differ. "+
			"Use it only to remember; do not continue, repeat, or replay it.]", now)
		for i, p := range ordered {
			if i == 0 || ordered[i-1].row != p.row {
				fmt.Fprintf(&out, "\n\n[Turn %d, %d turns ago, %s]\n", turns[p.row], now-turns[p.row], speakers[p.row])
			} else {
				out.WriteString("\n\n")
			}
			out.WriteString(p.text)
		}
		fmt.Fprintf(&out, "\n\n[End of quotes. The present is turn %d.]", now)
		return out.String()
	}
	var chosen []recallPassage
	best := ""
	for _, p := range found {
		if strings.Contains(present, p.text) {
			continue
		}
		// A passage that does not fit leaves room for a shorter one.
		if text := render(append(chosen, p)); countText(count, text) <= budget {
			chosen = append(chosen, p)
			best = text
		}
	}
	numbers := make([]int, len(chosen))
	for i, p := range chosen {
		numbers[i] = turns[p.row]
	}
	slices.Sort(numbers)
	names := make([]string, 0, len(numbers))
	for _, n := range slices.Compact(numbers) {
		names = append(names, strconv.Itoa(n))
	}
	return best, names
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

// recallLabels names the turn and the speaker of every row, and the turn that
// opens after them. A user row or a greeting opens a turn, and the first turn is
// 0, as in the chat view.
func recallLabels(rows []Row, rules RenderRules) (turns []int, speakers []string, next int) {
	turns, speakers = make([]int, len(rows)), make([]string, len(rows))
	for i, row := range rows {
		if isUserRow(row) || isGreetingRow(row) {
			next++
		}
		turns[i] = max(next-1, 0)
		name := rules.Universe
		if isUserRow(row) {
			name = rules.User
		}
		if member := strings.TrimSpace(row.Member); member != "" && rules.Names[member] != "" {
			name = cmp.Or(row.Speaker, rules.Names[member])
		}
		if name = strings.TrimSpace(name); name == "" {
			name = row.Role
		}
		speakers[i] = name
	}
	return turns, speakers, next
}
