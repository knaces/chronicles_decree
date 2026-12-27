package scroll

import "fmt"

// Hint kinds and causes. A hint is about a prompt that works but is tight; it
// never stops a reply.
const (
	HintAppend   = "append"   // no room for new turns: every turn rebuilds the prompt
	HintRebuilds = "rebuilds" // recent turns rebuilt often for lack of room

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
func appendHint(report BudgetReport, round, limit int) (BudgetHint, bool) {
	room := report.Available - report.Used.Verbatim - report.Used.Compression - report.Used.Summary
	if round <= 0 {
		round = min(MinCurrentTurnBuffer, report.MCW/10)
	}
	if room >= round {
		return BudgetHint{}, false
	}
	cause, advice := tightCause(report.MCW, limit, report.Hard.Instructions, report.Hard.Lore)
	return BudgetHint{Kind: HintAppend, Cause: cause, Message: fmt.Sprintf(
		"tight context: %d tokens are left for new turns, so every turn rebuilds the prompt and the provider's cache does not help. %s",
		max(room, 0), advice)}, true
}

// Bounds of the rebuild hint. They judge how often is often and change nothing
// about the prompt, so they are not settings.
const (
	rebuildHintMinCount  = 3 // fewer rebuilds say nothing about the chat
	rebuildHintMinWindow = 8 // turns looked at, or one automatic interval if longer
	rebuildHintMinGap    = 2 // turns between rebuilds; at this distance or more
	rebuildHintMaxGap    = 4 // they are the normal cycle, at small and large sizes
)

// RebuildHint reports a chat whose recent turns, newest first, ran out of room
// nearly every time. Turns that fill the room and then cause a rebuild are the
// normal cycle and give no hint; only rebuilds far closer together than the
// automatic interval of the context size do. Other reasons never count. Turns at another context
// size are left out, so a changed size starts over.
func RebuildHint(turns []PromptBuild) (BudgetHint, bool) {
	if len(turns) == 0 {
		return BudgetHint{}, false
	}
	size := turns[0].ContextSize
	auto := AutoRebuildTurns(size)
	gap := min(max(auto/4, rebuildHintMinGap), rebuildHintMaxGap)
	window := max(auto, rebuildHintMinWindow)
	seen, count, newest := 0, 0, -1
	for i, turn := range turns {
		if i == window || turn.ContextSize != size {
			break
		}
		seen++
		if turn.Rebuilt && turn.Reason == BuildRoom {
			count++
			if newest < 0 {
				newest = i
			}
		}
	}
	if count < rebuildHintMinCount || seen >= count*gap || newest >= gap {
		return BudgetHint{}, false
	}
	latest := turns[newest]
	cause, advice := tightCause(size, latest.ContextLimit, latest.Instructions, latest.Lore)
	return BudgetHint{Kind: HintRebuilds, Cause: cause, Message: fmt.Sprintf(
		"The prompt ran out of room and was built again in %d of the last %d turns, so the provider's cache helps less and replies can start later. %s",
		count, seen, advice)}, true
}

// tightCause blames the instructions or the lore when they take half of the
// window, and the size of the window otherwise. limit is the most the model
// takes (0 = not known); a larger context is only advised below it.
func tightCause(mcw, limit, instructions, loreTokens int) (cause, advice string) {
	raise := "raise the context size"
	switch {
	case limit <= 0:
		raise += " if the model allows it"
	case mcw >= limit:
		raise = "use a model with a larger context"
	}
	switch {
	case (instructions+loreTokens)*2 < mcw:
		return CauseContext, fmt.Sprintf(
			"The context size (%d) is small for this chat; %s, or keep fewer recent verbatim turns.", mcw, raise)
	case loreTokens > instructions:
		return CauseLore, fmt.Sprintf(
			"Lore takes %d of %d tokens; trim the lorebooks (entries that ignore the budget always go in), or %s.", loreTokens, mcw, raise)
	default:
		return CauseInstructions, fmt.Sprintf(
			"Instructions take %d of %d tokens; shorten them, or %s.", instructions, mcw, raise)
	}
}

func hintMessages(hints []BudgetHint) []string {
	out := make([]string, 0, len(hints))
	for _, hint := range hints {
		out = append(out, hint.Message)
	}
	return out
}
