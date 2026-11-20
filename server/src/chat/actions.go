// Reply-block actions: the ordered instruction → parse → dispatch pipeline for
// model output. <preplan> and <state> are the built-in blocks; a new block
// (expressions, trackers, guided generation) is an entry here plus its parser
// and handler, not another regex in the reply path.
package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/summarizer"
)

// replyActions is the ordered block pipeline for one reply.
//
// Order matters: blocks are stripped in slice order, so <preplan> is removed
// before <state> is parsed (the preplan body can contain anything).
func (m *Manager) replyActions() []action.Action {
	return []action.Action{
		// <preplan> is strip-only: the pipeline keeps its bodies for the
		// history summary and there is no side effect to apply.
		{Tag: summarizer.PreplanTag},
		{
			// <state> rewrites enabled writable chat notes and only ever fires
			// on the main scene reply (party/universe reactions never write).
			Tag:      chatsettings.StateTag,
			MainOnly: true,
			Parse: func(bodies []string) (any, error) {
				return chatsettings.ParseStateSections(bodies), nil
			},
			Apply: func(ctx context.Context, req action.Request, payload any) error {
				updates, _ := payload.(map[string]string)
				if len(updates) == 0 {
					return nil
				}
				// A failed note write must never discard the generated reply.
				_ = m.applyStateWrites(ctx, req.ChatID, updates)
				return nil
			},
		},
	}
}

// runReplyActions strips registered blocks from a reply and dispatches them.
func (m *Manager) runReplyActions(ctx context.Context, chatID int64, final string, main bool) action.Result {
	return action.Run(ctx, final, m.replyActions(), action.Request{ChatID: chatID, Main: main})
}

// preplanSummary joins the extracted <preplan> bodies (the history anchor).
func preplanSummary(result action.Result) string {
	return strings.Join(result.Blocks[summarizer.PreplanTag], "\n")
}
