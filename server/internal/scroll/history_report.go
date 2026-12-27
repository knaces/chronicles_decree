package scroll

import "strings"

// historyForm is how the text of a row was really sent.
type historyForm int

const (
	formVerbatim historyForm = iota
	formCompressed
	formCOT
)

// headRow is one row the summary head holds, in the form it was placed.
type headRow struct {
	id     string
	form   historyForm
	tokens int
	hasCOT bool // also one that was passed over for saving too little
}

// HistoryPart is what one form of history takes in a built prompt.
type HistoryPart struct {
	Turns  int `json:"turns"`
	Tokens int `json:"tokens"`
}

// HistoryReport counts the turns of a built prompt by the form they were sent
// in. Turns are numbered as the chat numbers them; one that was sent in several
// forms counts once, as COT before compressed before verbatim.
type HistoryReport struct {
	COT        HistoryPart `json:"cot"`
	Compressed HistoryPart `json:"compressed"`
	Verbatim   HistoryPart `json:"verbatim"`
	// WithoutCOT are the turns of the COT layer whose replies had no COT, so
	// they were sent compressed or verbatim.
	WithoutCOT int `json:"without_cot"`
	FirstTurn  int `json:"first_turn"` // oldest turn sent
	LastTurn   int `json:"last_turn"`  // newest turn of the chat
}

// historyReport reads the final blocks, so turns the window trim dropped do not
// count. head are the rows inside the summary head block.
func historyReport(blocks []Block, head []headRow, rows []Row) *HistoryReport {
	byID := make(map[string]Row, len(rows))
	out := &HistoryReport{}
	for _, row := range rows {
		byID[row.ID] = row
		out.LastTurn = max(out.LastTurn, row.Turn)
	}
	forms := map[int]historyForm{}
	see := func(id string, form historyForm) (Row, bool) {
		row, ok := byID[id]
		if !ok {
			return row, false
		}
		if seen, ok := forms[row.Turn]; !ok || form > seen {
			forms[row.Turn] = form
		}
		return row, true
	}
	replies := map[int]bool{} // turns of the head with a reply in it
	withCOT := map[int]bool{}
	for _, b := range blocks {
		switch {
		case b.Source == SourceSummaryHead:
			total, compressed, verbatim := 0, 0, 0
			for _, item := range head {
				total += item.tokens
				switch item.form {
				case formCompressed:
					compressed += item.tokens
				case formVerbatim:
					verbatim += item.tokens
				}
				row, ok := see(item.id, item.form)
				if ok && !isUserRow(row) && !isGreetingRow(row) {
					replies[row.Turn] = true
					withCOT[row.Turn] = withCOT[row.Turn] || item.hasCOT
				}
			}
			if total == 0 {
				out.COT.Tokens += b.Tokens
				continue
			}
			// The head is one text: its size, line breaks and filled-in macros
			// included, is shared out by the size of the rows.
			c := b.Tokens * compressed / total
			v := b.Tokens * verbatim / total
			switch rest := b.Tokens - c - v; {
			case compressed+verbatim < total:
				out.COT.Tokens += rest
			case compressed > 0:
				c += rest
			default:
				v += rest
			}
			out.Compressed.Tokens += c
			out.Verbatim.Tokens += v
		case b.TurnID != "" && (b.Source == SourceChatTurn || b.Source == SourceTransientTurn):
			form, part := formVerbatim, &out.Verbatim
			if b.Compressed {
				form, part = formCompressed, &out.Compressed
			}
			part.Tokens += b.Tokens
			see(b.TurnID, form)
		}
	}
	first := true
	for turn, form := range forms {
		if first || turn < out.FirstTurn {
			out.FirstTurn, first = turn, false
		}
		switch form {
		case formCOT:
			out.COT.Turns++
		case formCompressed:
			out.Compressed.Turns++
		default:
			out.Verbatim.Turns++
		}
	}
	for turn := range replies {
		if !withCOT[turn] {
			out.WithoutCOT++
		}
	}
	return out
}

// A COT has to save at least a quarter of its message; below that the message
// itself says more for about the same tokens.
const cotLimitNum, cotLimitDen = 3, 4

func cotSaves(cot, full string, count func(string) int) bool {
	return countText(count, cot)*cotLimitDen <= countText(count, full)*cotLimitNum
}

// summaryRowText picks the representation used in the summary head: the COT
// kept as the row's summary where it saves enough, else compressed text (only
// while the compression bucket is enabled), else the original text.
func summaryRowText(row Row, count func(string) int, allowCompressed bool) (string, historyForm) {
	if s := strings.TrimSpace(row.Summary); s != "" && cotSaves(s, row.Text, count) {
		return s, formCOT
	}
	if s := strings.TrimSpace(row.CompressedText); allowCompressed && s != "" {
		return s, formCompressed
	}
	return strings.TrimSpace(row.Text), formVerbatim
}
