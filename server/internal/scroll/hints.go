package scroll

import "fmt"

// Hint kinds and causes. A hint is about a prompt that works but is tight; it
// never stops a reply.
const (
	HintAppend = "append" // no room for new turns: every turn rebuilds the prompt
	HintReply  = "reply"  // the reply may run into the end of the window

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

// recentSizes measures the newest rounds: the average round and the longest
// reply in them.
func recentSizes(groups [][]Row, count func(string) int) (round, reply int) {
	newest := groups[max(len(groups)-DefaultRecentRounds, 0):]
	if len(newest) == 0 {
		return 0, 0
	}
	for _, row := range flattenRowGroups(newest) {
		if row.Role == "assistant" {
			reply = max(reply, countText(count, row.Text))
		}
	}
	return groupListTokensRows(newest, count, false) / len(newest), reply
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

// replyHint reports a prompt that leaves less than the reply is expected to
// need: its set size, or the length of the recent replies.
func replyHint(report BudgetReport, conn ConnectionSnapshot, total, reply int) (BudgetHint, bool) {
	// A chat window past the connection's own says nothing about the real one.
	if conn.ContextSize <= 0 || report.MCW > conn.ContextSize {
		return BudgetHint{}, false
	}
	room, need := conn.ContextSize-total, max(conn.OutputReserve, reply)
	if room >= need {
		return BudgetHint{}, false
	}
	cause, advice := tightCause(report)
	return BudgetHint{Kind: HintReply, Cause: cause, Message: fmt.Sprintf(
		"tight context: %d tokens are left for the reply, which may need %d, so it can end early. %s",
		max(room, 0), need, advice)}, true
}

// tightCause blames the instructions or the lore when they take half of the
// window, and the size of the window otherwise.
func tightCause(report BudgetReport) (cause, advice string) {
	instructions, loreTokens := report.Hard.Instructions, report.Hard.Lore
	switch {
	case (instructions+loreTokens)*2 < report.MCW:
		return CauseContext, fmt.Sprintf(
			"The context size (%d for the prompt) is small for this chat; raise it, or keep fewer recent rounds.", report.MCW)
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
