package chat

import (
	"context"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/scroll"
)

// renderedPrompt is the result of the one prepared-prompt path: the trimmed
// blocks, the provider messages, and the budget report.
type renderedPrompt struct {
	Blocks   []scroll.Block
	Messages []api.Message
	Budget   prompt.BudgetInfo
}

// renderMessages is the one prepared-prompt path. It trims the blocks against
// the effective window and converts them through prompt.Messages, so scene,
// party single/grouped, universe reactions, and the debug preview cannot
// drift from one another. target selects the request-side rule target;
// prefixLen marks the protected cached prefix; maxWindow <= 0 disables
// trimming (used only by callers that already bound the blocks).
func (m *Manager) renderMessages(ctx context.Context, chatID int64,
	blocks []scroll.Block, prefixLen, maxWindow int, target string,
) renderedPrompt {
	blocks, budget := prompt.Budget(blocks, prefixLen, maxWindow, m.tokenCounter(ctx, chatID))
	rules := m.promptRules(ctx, chatID)
	rules.Target = target
	return renderedPrompt{
		Blocks:   blocks,
		Messages: prompt.Messages(blocks, rules),
		Budget:   budget,
	}
}
