package space

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

// partyHooks wires the party manager's cross-domain read hooks to the profile
// managers. Party remains the only writer of party_state/party_member.
func partyHooks(
	chatManager *chat.Manager,
	providers *provider.Manager,
	characters *character.Manager,
	profile *config.ProfileConfig,
	defs *defaults.Manager,
	charactersJoined func(context.Context, storage.Tx, []string) error,
) party.Hooks {
	return party.Hooks{
		ChatExists: func(ctx context.Context, chatID string) error {
			_, err := chatManager.Get(ctx, chatID)
			return err
		},
		ResolveCharacter: func(ctx context.Context, id string) (party.Character, error) {
			sheet, err := characters.Get(ctx, id)
			if err != nil {
				return party.Character{}, err
			}
			return party.Character{ID: sheet.ID, Name: sheet.DisplayName}, nil
		},
		ProfilePersona: func(ctx context.Context) (string, string, error) {
			if profile == nil || defs == nil {
				return "", "", nil
			}
			effective, err := effectiveProfileValues(ctx, profile, defs)
			if err != nil {
				return "", "", err
			}
			raw, ok := config.GetPath(effective, "party.user_character_id")
			if !ok {
				return "", "", nil
			}
			characterID, _ := raw.(string)
			characterID = strings.TrimSpace(characterID)
			if characterID == "" {
				return "", "", nil
			}
			return characterID, "", nil
		},
		ConnectionExists: connectionExistsHook(providers),
		RefreshGreeting:  chatManager.RefreshGreetingTx,
		MemberRenamed:    chatManager.MemberRenamedTx,
		RenameDone:       chatManager.MemberRenamed,
		CharactersJoined: charactersJoined,
	}
}
