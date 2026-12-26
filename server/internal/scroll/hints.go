package scroll

import "fmt"

// Hint kinds and causes. A hint is about a prompt that works but is tight; it
// never stops a reply.
const (
	HintAppend = "append" // no room for new turns: every turn rebuilds the prompt

	CauseInstructions = "instructions"
	CauseLore         = "lore"
	CauseContext      = "context"
)

// BudgetHint names what makes a working prompt tight and what helps.
type BudgetHint struct {
	Kind    string `json:"kind"`
	Cause   string `json:"cause"`
	Message string `json:"message"`
}

// recentRoundSize is the average size of the newest rounds in tokens.
func recentRoundSize(groups [][]Row, count func(string) int) int {
	newest := groups[max(len(groups)-DefaultRecentRounds, 0):]
	if len(newest) == 0 {
		return 0
	}
	return groupListTokensRows(newest, count, false) / len(newest)
}

// appendHint reports a prompt built with less free room than one round takes.
func appendHint(report BudgetReport, round int) (BudgetHint, bool) {
	room := report.Available - report.Used.Verbatim - report.Used.Compression - report.Used.Summary
	if round <= 0 {
		round = min(MinCurrentTurnBuffer, report.MCW/10)
	}
	if room >= round {
		return BudgetHint{}, false
	}
	cause, advice := tightCause(report)
	return BudgetHint{Kind: HintAppend, Cause: cause, Message: fmt.Sprintf(
		"tight context: %d tokens are left for new turns, so every turn rebuilds the prompt and the provider's cache does not help. %s",
		max(room, 0), advice)}, true
}

// tightCause blames the instructions or the lore when they take half of the
// window, and the size of the window otherwise.
func tightCause(report BudgetReport) (cause, advice string) {
	instructions, loreTokens := report.Hard.Instructions, report.Hard.Lore
	switch {
	case (instructions+loreTokens)*2 < report.MCW:
		return CauseContext, fmt.Sprintf(
			"The context size (%d) is small for this chat; raise it, or keep fewer recent rounds.", report.MCW)
	case loreTokens > instructions:
		return CauseLore, fmt.Sprintf(
			"Lore takes %d of %d tokens; trim the lorebooks (entries that ignore the budget always go in), or raise the context size.", loreTokens, report.MCW)
	default:
		return CauseInstructions, fmt.Sprintf(
			"Instructions take %d of %d tokens; shorten them, or raise the context size.", instructions, report.MCW)
	}
}

func hintMessages(hints []BudgetHint) []string {
	out := make([]string, 0, len(hints))
	for _, hint := range hints {
		out = append(out, hint.Message)
	}
	return out
}
