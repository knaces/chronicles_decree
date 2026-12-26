package space

import (
	"context"

	"chronicles-decree/server/internal/chat"
)

// CreateChat creates a chat and adds the picked characters of its universe to
// the party. universeCharacters are keys inside the card; nil takes the default
// of the card. They become library characters first, because the party holds
// nothing else. A failure after that leaves those library characters in place,
// and a retry reuses them.
func (s *Space) CreateChat(ctx context.Context, in chat.CreateInput, universeCharacters []string) (chat.Chat, error) {
	if err := s.Chat.CheckCreate(ctx, in); err != nil {
		return chat.Chat{}, err
	}
	if universeCharacters == nil && in.UniverseID != "" {
		card, err := s.Universes.Get(ctx, in.UniverseID)
		if err != nil {
			return chat.Chat{}, err
		}
		if card.Data.CharactersDefaultOn {
			for _, row := range card.Data.Characters {
				universeCharacters = append(universeCharacters, row.Key)
			}
		}
	}
	if len(universeCharacters) > 0 {
		added, err := s.Catalog.AddUniverseCharacters(ctx, in.UniverseID, universeCharacters)
		if err != nil {
			return chat.Chat{}, err
		}
		ids := append([]string{}, in.PartyCharacterIDs...)
		for _, item := range added.Results {
			ids = append(ids, item.ID)
		}
		in.PartyCharacterIDs = ids
	}
	return s.Chat.Create(ctx, in)
}
