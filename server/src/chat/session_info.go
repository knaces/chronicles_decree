package chat

import (
	"context"
	"fmt"
	"strconv"

	"chronicles-decree/server/src/chatsettings"
)

// SessionInfo is the created/loaded session view.
type SessionInfo struct {
	ID               int64                         `json:"id"`
	Name             string                        `json:"name,omitempty"`
	BranchOf         int64                         `json:"branch_of,omitempty"`
	BranchTurn       int64                         `json:"branch_turn,omitempty"`
	UniverseName     string                        `json:"universe"`
	ScenarioName     string                        `json:"scenario,omitempty"`
	GreetingIndex    *int                          `json:"greeting_index,omitempty"` // nil = none selected
	ConnectionID     int64                         `json:"connection_id,omitempty"`
	CreatedAt        int64                         `json:"created_at"`
	LastActivity     int64                         `json:"last_activity"`
	Instructions     map[string]bool               `json:"instructions,omitempty"`      // per-chat overrides
	PostInstructions map[string]bool               `json:"post_instructions,omitempty"` // per-chat overrides
	Promptbook       map[string]bool               `json:"promptbook,omitempty"`        // per-chat toggles
	PromptbookRefs   []string                      `json:"promptbook_refs,omitempty"`   // chat-scoped refs
	LorebookRefs     []string                      `json:"lorebook_refs,omitempty"`     // attached user lorebooks
	Party            *PartySettings                `json:"party,omitempty"`             // effective party config
	PartyOverrides   *PartySettingsPatch           `json:"party_overrides,omitempty"`   // raw chat overrides
	Image            *ImageSettings                `json:"image,omitempty"`             // effective image config
	ImageInherited   *ImageSettings                `json:"image_inherited,omitempty"`   // image config without chat overrides
	ImageOverrides   *ImageSettingsPatch           `json:"image_overrides,omitempty"`   // raw chat image overrides
	History          *HistorySettings              `json:"history,omitempty"`           // effective history pull config
	HistoryInherited *HistorySettings              `json:"history_inherited,omitempty"` // history without chat overrides
	HistoryOverrides *HistorySettingsPatch         `json:"history_overrides,omitempty"` // raw chat history overrides
	StateEnabled     bool                          `json:"state_enabled"`               // chat-level state-note toggle
	Actions          map[string]bool               `json:"actions,omitempty"`           // chat-level action toggles (<db>)
	RegexDisabled    []string                      `json:"regex_disabled,omitempty"`    // chat-scoped disabled rule ids
	Context          *chatsettings.ContextSettings `json:"context,omitempty"`           // raw window budget overrides
	Compressor       map[string]any                `json:"compressor,omitempty"`        // raw compression overrides
	Greetings        []string                      `json:"greetings,omitempty"`         // scenario first messages
}

// SessionInfo loads the session view from universe_settings.
func (m *Manager) SessionInfo(ctx context.Context, chatID int64) (SessionInfo, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return SessionInfo{}, err
	}
	universeName := settings[SettingUniverse]
	if universeName == "" {
		return SessionInfo{}, fmt.Errorf("chat: session %d has no universe stamp", chatID)
	}
	connectionID, _ := strconv.ParseInt(settings[SettingConnection], 10, 64)
	createdTs, _ := strconv.ParseInt(settings[SettingCreated], 10, 64)
	activity, err := m.store.LastActivity(ctx, chatID)
	if err != nil {
		return SessionInfo{}, err
	}
	info := SessionInfo{
		ID: chatID, Name: settings[chatsettings.Name],
		UniverseName: universeName,
		ScenarioName: settings[SettingScenario],
		ConnectionID: connectionID, CreatedAt: createdTs, LastActivity: activity,
		Instructions:     chatsettings.ParseToggles(settings[SettingToggles]),
		PostInstructions: chatsettings.ParseToggles(settings[SettingPostToggles]),
		Promptbook:       chatsettings.ParseToggles(settings[SettingPromptbookToggles]),
		PromptbookRefs:   parseRefs(settings[SettingPromptbookRefs]),
		LorebookRefs:     parseRefs(settings[SettingLorebookRefs]),
		StateEnabled:     chatsettings.StateEnabled(settings),
		Actions:          chatsettings.ParseActions(settings[chatsettings.Actions]),
		RegexDisabled:    m.regexDisabled(ctx, chatID),
	}
	info.BranchOf, _ = strconv.ParseInt(settings[chatsettings.BranchOf], 10, 64)
	info.BranchTurn, _ = strconv.ParseInt(settings[chatsettings.BranchTurn], 10, 64)
	if party, err := m.EffectivePartySettings(ctx, chatID); err == nil {
		info.Party = &party
	}
	info.PartyOverrides = ParsePartySettingsPatch(settings[SettingParty])
	if inherited, effective, err := m.imageSettingsLayers(ctx, settings); err == nil {
		info.Image = &effective
		info.ImageInherited = &inherited
	}
	info.ImageOverrides = ParseImageSettingsPatch(settings[SettingImage])
	inheritedHistory, effectiveHistory := m.historySettingsLayers(ctx, settings)
	info.History = &effectiveHistory
	info.HistoryInherited = &inheritedHistory
	info.HistoryOverrides = ParseHistorySettingsPatch(settings[SettingHistory])
	if cs := contextSettingsFromSettings(settings); cs.MaxTokens > 0 || cs.RebuildTurns > 0 {
		info.Context = &cs
	}
	info.Compressor = ParseCompressorSettings(settings[chatsettings.Compressor])
	if m.universes != nil {
		if card, ok := m.universes.Get(universeName); ok {
			info.Instructions = card.ClampToggles(info.Instructions)
			info.PostInstructions = card.ClampToggles(info.PostInstructions)
			if sc, ok := card.Scenario(settings[SettingScenario]); ok {
				info.Greetings = append([]string(nil), sc.FirstMessages...)
			}
		}
	}
	if idx, err := strconv.Atoi(settings[SettingGreeting]); err == nil && idx >= 0 {
		g := idx
		info.GreetingIndex = &g
	}
	return info, nil
}
