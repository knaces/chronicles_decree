package space

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/universe"
)

func connectionExistsHook(providers *provider.Manager) func(ctx context.Context, id string) (bool, error) {
	return func(ctx context.Context, id string) (bool, error) {
		if _, err := providers.GetConnection(ctx, id); err != nil {
			if apperr.Is(err, apperr.CodeNotFound) {
				return false, nil
			}
			return false, err
		}
		return true, nil
	}
}

// chatHooks wires the chat manager's cross-domain read hooks to the profile
// managers. All lookups are read-only profile reads; chat remains the only
// chat-tier writer.
func chatHooks(
	universes *universe.Manager,
	providers *provider.Manager,
	promptbooks *promptbook.Manager,
	lorebooks *lorebook.Manager,
) chat.Hooks {
	return chat.Hooks{
		NormalizeLoreSpec: normalizeLoreSpec,
		ResolveUniverse: func(ctx context.Context, id string) (chat.UniverseInfo, error) {
			card, err := universes.Get(ctx, id)
			if err != nil {
				return chat.UniverseInfo{}, err
			}
			info := chat.UniverseInfo{DisplayName: card.DisplayName}
			for _, sc := range card.Data.Scenarios {
				greetings := append([]string{}, sc.Greetings...)
				info.Scenarios = append(info.Scenarios, chat.UniverseScenario{
					Name:      sc.Name,
					Greetings: greetings,
				})
			}
			return info, nil
		},
		ConnectionExists: connectionExistsHook(providers),
		PromptbookExists: func(ctx context.Context, id string) (bool, error) {
			if _, err := promptbooks.Get(ctx, id); err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return false, nil
				}
				return false, err
			}
			return true, nil
		},
		ResolveProfileLoreEntry: func(ctx context.Context, bookID, entryID string) (string, string, bool, error) {
			entry, err := lorebooks.GetEntry(ctx, bookID, entryID)
			if err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return "", "", false, nil
				}
				return "", "", false, err
			}
			var spec lore.Spec
			text := ""
			if err := json.Unmarshal(entry.Spec, &spec); err == nil {
				text = spec.Description
			}
			return entry.Key, text, true, nil
		},
	}
}
