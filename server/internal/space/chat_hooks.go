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
	"chronicles-decree/server/internal/music"
	"chronicles-decree/server/internal/party"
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

// chatSettingDefaults maps the chat settings a chat takes over when it is made
// to the profile value they start with. A setting belongs here when someone
// would tune it for one chat; anything else stays with the profile
// (server/docs/configuration.md, "Creation defaults").
var chatSettingDefaults = map[string]string{
	chat.SettingConnectionID:            profileChatConnectionKey,
	party.SettingResponseConnectionID:   "party.role.response_connection_id",
	party.SettingGenerationConnectionID: "party.role.generation_connection_id",
	party.SettingWorldAdvance:           party.SettingWorldAdvance,
	party.SettingChatReadingSpeed:       party.SettingChatReadingSpeed,
	party.SettingChatWorld:              party.SettingChatWorld,
	party.SettingChatWorldTriggers:      party.SettingChatWorldTriggers,
	imageSettingConnectionID:            imageSettingConnectionID,
	imageSettingTextConnectionID:        imageSettingTextConnectionID,
	imageSettingAutoEvery:               imageSettingAutoEvery,
	imageSettingAutoMax:                 imageSettingAutoMax,
	imageSettingAutoTurns:               imageSettingAutoTurns,
	imageSettingAutoRest:                imageSettingAutoRest,
	imageSettingAutoPerSpeaker:          imageSettingAutoPerSpeaker,
	imageSettingSceneBackgrounds:        imageSettingSceneBackgrounds,
	imageSettingScenesPerPlace:          imageSettingScenesPerPlace,
	imageSettingMaxTokens:               imageSettingMaxTokens,
	imageSettingMaxTurns:                imageSettingMaxTurns,
	imageSettingWidth:                   imageSettingWidth,
	imageSettingHeight:                  imageSettingHeight,
	imageSettingSteps:                   imageSettingSteps,
	imageSettingCfg:                     imageSettingCfg,
	speechSettingConnectionID:           speechSettingConnectionID,
	speechSettingAuto:                   speechSettingAuto,
	speechSettingRead:                   speechSettingRead,
	speechSettingNarratorVoice:          speechSettingNarratorVoice,
	settingExpressionMode:               settingExpressionMode,
	music.SettingMode:                   music.SettingMode,
	music.SettingCategories:             music.SettingCategories,
	music.SettingConnectionID:           music.SettingConnectionID,
	music.SettingAutoMax:                music.SettingAutoMax,
	music.SettingAutoTurns:              music.SettingAutoTurns,
	music.SettingAutoRest:               music.SettingAutoRest,
	music.SettingPerMood:                music.SettingPerMood,
	chat.SettingInternetPictures:        chat.SettingInternetPictures,
	scrollSettingLorePercent:            scrollSettingLorePercent,
	scrollSettingLoreTokens:             scrollSettingLoreTokens,
	scrollSettingRecallTokens:           scrollSettingRecallTokens,
	scrollSettingExampleMode:            scrollSettingExampleMode,
	scrollSettingExampleTurns:           scrollSettingExampleTurns,
}

func profileSettingDefaults(profile *config.ProfileConfig, defs *defaults.Manager) func(context.Context) (map[string]any, error) {
	return func(ctx context.Context) (map[string]any, error) {
		values, err := effectiveProfileValues(ctx, profile, defs)
		if err != nil {
			return nil, err
		}
		out := make(map[string]any, len(chatSettingDefaults))
		for key, path := range chatSettingDefaults {
			value, ok := config.GetPath(values, path)
			// A chat cannot run without its main connection, so one made before
			// there is a default does not hold on to "none".
			if !ok || value == nil || (key == chat.SettingConnectionID && value == "") {
				continue
			}
			out[key] = value
		}
		return out, nil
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
			info := chat.UniverseInfo{DisplayName: card.DisplayName, LorebookDefaultOff: card.Data.LorebookDefaultOff}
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
		SettingDefaults:    profileSettingDefaults(profile, defs),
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
