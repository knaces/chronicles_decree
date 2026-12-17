package chat

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// PromptProfileData is the profile-owned prompt input resolved by the space
// composition for one chat settings/roster view.
type PromptProfileData struct {
	Card       *scroll.Card
	Scenario   *scroll.Scenario
	Characters map[string]scroll.CharacterSheet
	Promptbook []scroll.PromptbookEntry
	// ProfileLore carries profile-scope lore entries in the order the space
	// composition resolves them; Snapshot appends them to Snapshot.ChatLore
	// after chat G1 entries without reordering or rewriting fields.
	ProfileLore         []lore.Entry
	Scroll              scroll.ScrollSettings
	ActionWriter        string
	ImageModel          string
	FinalInstruction    string
	FinalRole           string
	PartyPrompts        scroll.PartyPrompts
	UniversePrompts     scroll.UniversePrompts
	ImagePrompts        scroll.ImagePrompts
	CardRules           regex.RuleSet
	ProfileRules        regex.RuleSet
	RequestRuleRevision string
}

// PromptSourceDeps are the injected cross-domain readers used by PromptSource.
// PartyRoster and ExtensionSnapshot run inside the chat read transaction; a
// nil PartyRoster yields an empty roster and a nil ExtensionSnapshot callback
// leaves Snapshot.Extensions nil. ResolveProfile is required.
type PromptSourceDeps struct {
	PartyRoster       func(ctx context.Context, tx storage.Tx) (scroll.PartyRoster, error)
	ResolveProfile    func(ctx context.Context, settings map[string]any, roster scroll.PartyRoster) (PromptProfileData, error)
	ExtensionSnapshot func(ctx context.Context, tx storage.Tx, settings map[string]any) (*scroll.ExtensionSnapshot, error)
}

// PromptSource implements scroll.PromptSource over one chat's committed state.
// Snapshot opens exactly one chat read session/transaction and performs all
// chat-tier reads plus the injected tx-scoped roster/extension reads inside it.
type PromptSource struct {
	manager *Manager
	deps    PromptSourceDeps
}

var _ scroll.PromptSource = (*PromptSource)(nil)

// NewPromptSource builds a PromptSource over manager and the injected deps.
func NewPromptSource(manager *Manager, deps PromptSourceDeps) *PromptSource {
	return &PromptSource{manager: manager, deps: deps}
}

// Snapshot returns the read-only prompt input for chatID from committed rows,
// chat settings, chat G1 lore plus profile lore carried by the resolver, the
// party roster, resolved profile data, and the extension snapshot. System
// rows are stored/searchable chat data and are excluded from prompt rows,
// LastCommittedRowID, and row activity; settings activity still counts. It
// reads the settings row once, never reads the uncommitted overlay tail, and
// performs no writes. A nil source/manager/profile resolver returns
// apperr.Internal.
func (s *PromptSource) Snapshot(ctx context.Context, chatID string) (scroll.Snapshot, error) {
	if s == nil || s.manager == nil || s.manager.store == nil || s.manager.profileDB == nil {
		return scroll.Snapshot{}, apperr.Internal(errors.New("chat prompt source: manager is required"))
	}
	if s.deps.ResolveProfile == nil {
		return scroll.Snapshot{}, apperr.Internal(errors.New("chat prompt source: profile resolver is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}

	var out scroll.Snapshot
	err := s.manager.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		rows, err := s.manager.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		settingsRow, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		settingsValues, err := decodeSettingsMap(settingsRow.dataJSON)
		if err != nil {
			return err
		}
		loreViews, err := s.manager.ChatLoreEntriesTx(ctx, tx)
		if err != nil {
			return err
		}
		var roster scroll.PartyRoster
		if s.deps.PartyRoster != nil {
			roster, err = s.deps.PartyRoster(ctx, tx)
			if err != nil {
				return err
			}
		}
		profileData, err := s.deps.ResolveProfile(ctx, settingsValues, roster)
		if err != nil {
			return err
		}
		var extensions *scroll.ExtensionSnapshot
		if s.deps.ExtensionSnapshot != nil {
			extensions, err = s.deps.ExtensionSnapshot(ctx, tx, settingsValues)
			if err != nil {
				return err
			}
		}

		scrollRows := make([]scroll.Row, 0, len(rows))
		lastCommittedRowID := ""
		var lastActivity int64
		for _, r := range rows {
			if r.Role == "system" {
				// Non-message system rows are chat data, never prompt history.
				continue
			}
			scrollRows = append(scrollRows, scroll.Row{
				ID:              r.ID,
				Position:        int(r.Position),
				Role:            r.Role,
				Text:            r.Text,
				Member:          r.MemberID,
				Origin:          r.Origin,
				Summary:         r.Summary,
				CompressedText:  r.CompressedText,
				CompressedAt:    r.CompressedAt,
				CompressedModel: r.CompressedModel,
			})
			if r.CreatedAt > lastActivity {
				lastActivity = r.CreatedAt
			}
			if r.UpdatedAt > lastActivity {
				lastActivity = r.UpdatedAt
			}
			lastCommittedRowID = r.ID
		}
		if settingsRow.updatedAt > lastActivity {
			lastActivity = settingsRow.updatedAt
		}

		chatSettings := mapPromptChatSettings(settingsValues)
		chatSettings.UserDisplayName = promptUserDisplayName(roster, profileData.Characters)
		if profileData.Card != nil {
			chatSettings.UniverseDisplayName = profileData.Card.Name
		}
		chatLore := mapChatLoreEntries(loreViews)
		if len(profileData.ProfileLore) > 0 {
			combined := make([]lore.Entry, 0, len(chatLore)+len(profileData.ProfileLore))
			combined = append(combined, chatLore...)
			combined = append(combined, profileData.ProfileLore...)
			chatLore = combined
		}

		out = scroll.Snapshot{
			Rows:                scrollRows,
			Settings:            chatSettings,
			ChatLore:            chatLore,
			Party:               roster,
			Card:                profileData.Card,
			Scenario:            profileData.Scenario,
			Characters:          profileData.Characters,
			Promptbook:          profileData.Promptbook,
			Extensions:          extensions,
			Scroll:              profileData.Scroll,
			ActionWriter:        profileData.ActionWriter,
			ImageModel:          profileData.ImageModel,
			FinalInstruction:    profileData.FinalInstruction,
			FinalRole:           profileData.FinalRole,
			PartyPrompts:        profileData.PartyPrompts,
			UniversePrompts:     profileData.UniversePrompts,
			ImagePrompts:        profileData.ImagePrompts,
			CardRules:           profileData.CardRules,
			ProfileRules:        profileData.ProfileRules,
			RequestRuleRevision: profileData.RequestRuleRevision,
			LastCommittedRowID:  lastCommittedRowID,
			// Phase I has no persisted commit sequence and the scroll engine
			// does not read CommitSeq; derive it from the newest committed
			// activity timestamp without adding schema.
			CommitSeq:      lastActivity,
			LastActivityAt: lastActivity,
		}
		return nil
	})
	if err != nil {
		return scroll.Snapshot{}, err
	}
	return out, nil
}

// promptUserDisplayName derives the user display name from the party roster's
// user row, falling back to the user character sheet name and then to an
// explicit empty string (no invented profile persona key).
func promptUserDisplayName(roster scroll.PartyRoster, characters map[string]scroll.CharacterSheet) string {
	for _, member := range roster.Members {
		if !member.IsUser {
			continue
		}
		if name := strings.TrimSpace(member.Name); name != "" {
			return name
		}
		if member.CharacterID != "" {
			if sheet, ok := characters[member.CharacterID]; ok {
				return strings.TrimSpace(sheet.Name)
			}
		}
		return ""
	}
	return ""
}

func mapChatLoreEntries(views []LoreEntryView) []lore.Entry {
	out := make([]lore.Entry, 0, len(views))
	for _, view := range views {
		var spec lore.Spec
		if err := json.Unmarshal(view.Spec, &spec); err != nil {
			// Malformed stored specs are skipped; a snapshot never fails on one.
			continue
		}
		entry, err := lore.Normalize(view.Key, spec)
		if err != nil {
			continue
		}
		entry.Home = view.Home
		entry.ID = strconv.FormatInt(view.ID, 10)
		out = append(out, entry)
	}
	return out
}

func mapPromptChatSettings(values map[string]any) scroll.ChatSettings {
	out := scroll.ChatSettings{
		ActionsDBEnabled: true,
	}
	if v, ok := values[SettingMaxTokens]; ok {
		if n, ok := vals.IntValue(v); ok {
			out.MaxTokens = &n
		}
	}
	if v, ok := values[SettingRebuildTurns]; ok {
		if n, ok := vals.IntValue(v); ok {
			out.RebuildTurns = &n
		}
	}
	if v, ok := values[SettingTogglesInstructions]; ok {
		if m, ok := settingBoolMap(v); ok {
			out.InstructionToggles = m
		}
	}
	if v, ok := values[SettingTogglesPromptbook]; ok {
		if m, ok := settingBoolMap(v); ok {
			out.PromptbookToggles = m
		}
	}
	if v, ok := values[SettingPromptbookRefs]; ok {
		if list := vals.StringSliceValue(v); list != nil {
			out.PromptbookRefs = list
		}
	}
	if v, ok := values[SettingRegexDisabled]; ok {
		if list := vals.StringSliceValue(v); list != nil {
			out.RegexDisabled = list
		}
	}
	if v, ok := values[SettingActionsDB]; ok {
		if b, ok := v.(bool); ok {
			out.ActionsDBEnabled = b
		}
	}
	if v, ok := values[SettingConnectionID]; ok {
		if s, ok := v.(string); ok {
			out.ConnectionID = strings.TrimSpace(s)
		}
	}
	return out
}

func settingBoolMap(v any) (map[string]bool, bool) {
	switch m := v.(type) {
	case map[string]bool:
		out := make(map[string]bool, len(m))
		for k, b := range m {
			out[k] = b
		}
		return out, true
	case map[string]any:
		out := make(map[string]bool, len(m))
		for k, raw := range m {
			b, ok := raw.(bool)
			if !ok {
				return nil, false
			}
			out[k] = b
		}
		return out, true
	default:
		return nil, false
	}
}
