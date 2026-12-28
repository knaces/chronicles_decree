package space

import (
	"context"
	"maps"
	"strings"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/regex"
	vals "chronicles-decree/server/internal/values"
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
		copies := map[string]string{}
		keys := vals.NormalizeRefs(universeCharacters)
		for i, item := range added.Results {
			ids = append(ids, item.ID)
			copies[keys[i]] = item.ID
		}
		in.PartyCharacterIDs = ids
		in.Settings = nameCopies(in.Settings, copies)
	}
	return s.Chat.Create(ctx, in)
}

// nameCopies turns the instruction switches of universe characters, which have
// no library id before the chat is made (universe:<key>/<name>), into those of
// their library copies.
func nameCopies(settings map[string]any, copies map[string]string) map[string]any {
	toggles, ok := settings[chat.SettingTogglesInstructions].(map[string]any)
	if !ok {
		return settings
	}
	renamed := maps.Clone(toggles)
	for key, id := range copies {
		for name, on := range toggles {
			if own, found := strings.CutPrefix(name, "universe:"+key+"/"); found {
				delete(renamed, name)
				renamed[regex.OwnedID(id, own)] = on
			}
		}
	}
	out := maps.Clone(settings)
	out[chat.SettingTogglesInstructions] = renamed
	return out
}
