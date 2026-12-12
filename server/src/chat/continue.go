package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// Continue generates a brand-new assistant turn after the current tail while
// keeping every existing reply in context. The tail must not be a user row
// (O-3): a prompt with no reply is the generate case, not continue. Swiping is
// different: it reopens the tail turn (its reply excluded from the prompt),
// while continue appends. The main-reply pipeline is shared with Reply; only
// the main and the anchor differ.
func (m *Manager) Continue(ctx context.Context, chatID, turnID int64, emit func(ReplyEvent) error) error {
	tail, err := m.tailTurn(ctx, chatID)
	if err != nil {
		return err
	}
	if turnID > 0 && tail.ID != turnID {
		return fmt.Errorf("%w: only the newest turn can be continued", apperr.ErrValidation)
	}
	if err := continueableTail(tail); err != nil {
		return err
	}
	// A pending swipe write belongs to the turn this continuation extends:
	// flush it before the payload reads history.
	if err := m.FlushSelections(ctx, chatID); err != nil {
		return err
	}
	return m.generateMainReply(ctx, chatID, mainReplyPlan{
		origin: "continue",
		main: func(context.Context) (scroll.Main, error) {
			return scroll.Main{Kind: scroll.MainContinue}, nil
		},
		boundary: func(ctx context.Context) (storage.ChatTurn, error) {
			return m.tailTurn(ctx, chatID)
		},
		// meta.phase carries the continue badge; the internal stage key keeps
		// the continuation from overwriting the prior primary slot.
		slot: "main:continue", phase: "continue",
	}, emit)
}

// continueableTail rejects a user-row tail: the prompt has no reply yet, so
// generate (a new reply) is the valid action. apperr.ErrGenerateRequired is the
// machine code the client routes on.
func continueableTail(tail storage.ChatTurn) error {
	if tail.Role == "user" {
		return fmt.Errorf("%w: continue needs an assistant tail", apperr.ErrGenerateRequired)
	}
	if tail.Role != "assistant" && tail.Role != "system" {
		return fmt.Errorf("%w: the newest turn is not a reply or prompt", apperr.ErrValidation)
	}
	return nil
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
