package scroll

import (
	"fmt"
	"math/rand"
	"strings"
	"testing"

	"chronicles-decree/server/internal/tokenizer"
)

// The older history is filled without counting all of it for every message, but
// it has to hold what counting the whole text each time would let in.
func TestShortenedHistoryIsWhatCountingAllOfItGives(t *testing.T) {
	words := strings.Fields("the lantern swung over harbor, \"Stay,\" /roll *quietly* 42 漢字 it's ... é 🙂 {{user}} {{party}} {{ }}")
	r := rand.New(rand.NewSource(1))
	text := func(most int) string {
		out := []string{}
		for range r.Intn(most + 1) {
			out = append(out, words[r.Intn(len(words))], []string{" ", " ", " ", "\n", "\n\n", " \n"}[r.Intn(6)])
		}
		return strings.Join(out, "")
	}
	for _, name := range []string{tokenizer.EncCl100k, tokenizer.EncO200k, tokenizer.EncP50k, tokenizer.RuneEncoding} {
		// The rebuild counts with the macros filled in.
		count := RenderRules{User: "/ann", Party: "Mira"}.expandedCount(tokenizer.NewFactory().ForConnection(name, "").Count)
		for range 40 {
			var groups [][]Row
			for i := range 30 {
				groups = append(groups, []Row{{ID: fmt.Sprint(i), Text: text(20), Summary: text(4), CompressedText: text(8)}})
			}
			budget, compressed := r.Intn(600), r.Intn(2) == 0
			var want []string // newest first
			for i := len(groups) - 1; i >= 0; i-- {
				row, _ := summaryRowText(groups[i][0], count, compressed)
				if row != "" && count(joinChronological(append(want[:len(want):len(want)], row))) <= budget {
					want = append(want, row)
				}
			}
			got, tokens, rows := buildSummaryHead(groups, count, budget, compressed)
			if whole := joinChronological(want); got != whole || tokens != count(whole) || len(rows) != len(want) {
				t.Fatalf("%s, budget %d: %d rows, %d tokens\n%q\nwant %d rows, %d tokens\n%q",
					name, budget, len(rows), tokens, got, len(want), count(whole), whole)
			}
		}
	}
}

func TestShortenedHistoryOfALongChatCountsEachMessageOnce(t *testing.T) {
	var groups [][]Row
	size := 0
	for i := range 1000 {
		row := Row{ID: fmt.Sprint(i), Text: strings.Repeat("a quiet word ", 5+i%20) + "."}
		size += len(row.Text) + 1
		groups = append(groups, []Row{row})
	}
	counted := 0
	_, _, rows := buildSummaryHead(groups, func(s string) int { counted += len(s); return len(s) / 4 }, 5000, false)
	// A message that is let in has its own tokens counted for the report too.
	if len(rows) < 50 || counted > 2*size {
		t.Fatalf("%d of %d characters counted for %d messages", counted, size, len(rows))
	}
}
