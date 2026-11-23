package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// Continue generates a brand-new assistant turn after the current tail while
// keeping every existing reply in context. It covers both the "new message"
// path (tail reply stays in context) and the "generate reply" path after a
// prompt (for example after bulk-deleting a reply): the tail may therefore be
// either an assistant reply or a user prompt. Swiping is different: it reopens
// the tail turn (its reply excluded from the prompt), while continue appends.
// The main-reply pipeline is shared with Reply; only the setup step differs.
func (m *Manager) Continue(ctx context.Context, chatID, turnID int64, emit func(ReplyEvent) error) error {
	tail, err := m.tailTurn(ctx, chatID)
	if err != nil {
		return err
	}
	if turnID > 0 && tail.ID != turnID {
		return fmt.Errorf("%w: only the newest turn can be continued", apperr.ErrValidation)
	}
	if tail.Role != "assistant" && tail.Role != "user" {
		return fmt.Errorf("%w: the newest turn is not a reply or prompt", apperr.ErrValidation)
	}
	return m.generateMainReply(ctx, chatID, mainReplyPlan{
		origin: "continue",
		// Moving on means the tail is now history: commit any open group,
		// then re-read the tail so the new reply anchors after what was
		// actually committed (the pre-commit tail may now be inside the
		// group). Same-group continuation is a separate design (see the
		// source audit B-03 note).
		setup: func(ctx context.Context) (storage.ChatTurn, error) {
			if err := m.CommitAllDraftGroups(ctx, chatID, true); err != nil {
				return storage.ChatTurn{}, err
			}
			return m.tailTurn(ctx, chatID)
		},
	}, emit)
}

// tailTurn returns the newest turn (assistant or not).
func (m *Manager) tailTurn(ctx context.Context, chatID int64) (storage.ChatTurn, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	if len(turns) == 0 {
		return storage.ChatTurn{}, fmt.Errorf("%w: chat has no turns", apperr.ErrValidation)
	}
	return turns[len(turns)-1], nil
}

// inTailGroup reports whether a turn can be regenerated: only the newest
// group is swipeable. A turn without a group qualifies only when it is the
// very last turn.
func inTailGroup(turns []storage.ChatTurn, target storage.ChatTurn) bool {
	if len(turns) == 0 {
		return false
	}
	last := turns[len(turns)-1]
	if target.Meta.GroupID == "" {
		return target.ID == last.ID
	}
	return last.Meta.GroupID == target.Meta.GroupID
}
