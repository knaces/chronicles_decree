// Reply-block actions: the ordered instruction → parse → dispatch pipeline for
// model output. <db> is the built-in block; a new block (expressions,
// trackers, guided generation) is an entry here plus its parser and handler,
// not another regex in the reply path.
package chat

import (
	"context"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
)

// replyActions is the ordered block pipeline for one reply.
//
// <db> is strip-only here: its command bodies run after the draft exists, so
// /lastreply can address the pending reply.
func (m *Manager) replyActions() []action.Action {
	return []action.Action{
		{Tag: chatsettings.ActionDB},
	}
}

// runReplyActions strips registered blocks from a reply and dispatches them.
func (m *Manager) runReplyActions(ctx context.Context, chatID int64, final string, main bool, replyCtx action.ReplyContext) action.Result {
	return action.Run(ctx, final, m.replyActions(), action.Request{ChatID: chatID, Main: main, Context: replyCtx})
}

// extractReplyBlocks strips the model's registered reply blocks from a final
// reply. <db> bodies are returned for execution after draft creation.
func (m *Manager) extractReplyBlocks(ctx context.Context, chatID int64, final string, main bool, replyCtx action.ReplyContext) action.Result {
	return m.runReplyActions(ctx, chatID, final, main, replyCtx)
}
