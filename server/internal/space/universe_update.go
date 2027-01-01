package space

import (
	"context"
	"log/slog"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/universe"
)

// UpdateUniverse replaces a card. A chat names its scenario, so renamed (old name
// to new) says which scenarios of the card are the same under another name, and
// the chats that play them follow. The card itself keeps no trace of it.
//
// The card is saved first and every chat is a database of its own: a chat that
// cannot be changed is logged, keeps the old name and says that its scenario is
// gone, and the save stands.
func (s *Space) UpdateUniverse(ctx context.Context, id string, expectedRevision int64, in universe.CardInput, renamed map[string]string) (universe.Card, error) {
	names := map[string]bool{}
	for _, sc := range in.Data.Scenarios {
		names[strings.TrimSpace(sc.Name)] = true
	}
	for _, name := range renamed {
		if !names[strings.TrimSpace(name)] {
			return universe.Card{}, apperr.Validation("invalid universe data", "renamed_scenarios: no scenario is named "+name)
		}
	}
	card, err := s.Universes.Update(ctx, id, expectedRevision, in)
	if err != nil || len(renamed) == 0 {
		return card, err
	}
	// The card is saved: a caller that hangs up must not leave half the chats behind.
	ctx = context.WithoutCancel(ctx)
	chats, err := s.Chat.List(ctx)
	if err != nil {
		slog.Error("universe: chats not listed to rename their scenario", "universe", card.ID, "error", err)
		return card, nil
	}
	for _, item := range chats {
		if _, err := s.Chat.RenameScenarios(ctx, item.ID, card.ID, renamed); err != nil && !chat.Skip(item.ID, err) {
			slog.Error("universe: scenario of a chat not renamed", "chat", item.ID, "error", err)
		}
	}
	return card, nil
}
