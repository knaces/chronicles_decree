// Reply-block actions: the ordered instruction → parse → dispatch pipeline for
// model output. <db> and <state> are the built-in blocks; a new block
// (expressions, trackers, guided generation) is an entry here plus its parser
// and handler, not another regex in the reply path.
package chat

import (
	"context"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
)

// replyActions is the ordered block pipeline for one reply.
//
// <db> is strip-only here: its command bodies run after the draft exists, so
// /lastreply can address the pending reply. <state> rewrites enabled writable
// chat notes and only ever fires on the main scene reply.
func (m *Manager) replyActions() []action.Action {
	return []action.Action{
		{Tag: chatsettings.DBActionTag},
		{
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
func (m *Manager) runReplyActions(ctx context.Context, chatID int64, final string, main bool, replyCtx action.ReplyContext) action.Result {
	return action.Run(ctx, final, m.replyActions(), action.Request{ChatID: chatID, Main: main, Context: replyCtx})
}
