package space

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/universe"
	vals "chronicles-decree/server/internal/values"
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

// profileRefDefaults reads one effective profile config ref list (shipped
// defaults merged with stored profile overrides) for chat creation snapshots.
func profileRefDefaults(profile *config.ProfileConfig, defs *defaults.Manager, path string) func(context.Context) ([]string, error) {
	return func(ctx context.Context) ([]string, error) {
		values, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return nil, err
		}
		return vals.NormalizeRefs(stringSlicePath(values, path)), nil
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
	profile *config.ProfileConfig,
	defs *defaults.Manager,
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
			for _, row := range card.Data.Cast {
				info.Cast = append(info.Cast, chat.UniverseCastRow{
					Name:        row.Name,
					CharacterID: row.CharacterID,
				})
			}
			return info, nil
		},
		ConnectionExists: connectionExistsHook(providers),
		ConnectionType: func(ctx context.Context, id string) (string, error) {
			conn, err := providers.GetConnection(ctx, id)
			if err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return "", nil
				}
				return "", err
			}
			return conn.Type, nil
		},
		PromptbookExists: func(ctx context.Context, id string) (bool, error) {
			if _, err := promptbooks.Get(ctx, id); err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return false, nil
				}
				return false, err
			}
			return true, nil
		},
		LorebookExists: func(ctx context.Context, id string) (bool, error) {
			if _, err := lorebooks.GetBook(ctx, id); err != nil {
				if apperr.Is(err, apperr.CodeNotFound) {
					return false, nil
				}
				return false, err
			}
			return true, nil
		},
		PromptbookDefaults: profileRefDefaults(profile, defs, "prompting.promptbook"),
		LorebookDefaults:   profileRefDefaults(profile, defs, "prompting.lorebook"),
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
