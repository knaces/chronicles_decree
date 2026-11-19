package chat

import (
	"context"

	"chronicles-decree/server/src/chat/prompt"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/tokenizer"
)

// defaultFinalMessageRole keeps the historical wire shape: the final
// instruction block is a user message for maximum provider compatibility.
const defaultFinalMessageRole = "user"

// promptRules builds the transform rule set shared by every prompt surface.
// The roster name map is the whole roster (including disabled/offstage
// members) so a historical speaker stays attributable after the cast
// changes; the tag threshold (>1 name) is unchanged.
func (m *Manager) promptRules(ctx context.Context, chatID int64) prompt.Rules {
	roster, hasUser := m.rosterDisplayNames(ctx, chatID)
	return prompt.Rules{
		User:          m.userDisplayName(ctx, chatID),
		Universe:      m.activeUniverseName(ctx, chatID),
		Names:         m.rosterNames(ctx, chatID),
		Roster:        roster,
		RosterHasUser: hasUser,
		PartyPrefix:   m.defaults.PartyPrefix,
		PartySuffix:   m.defaults.PartySuffix,
		Regex:         m.regexEngine(ctx, chatID),
		FinalRole:     m.finalMessageRole(ctx),
	}
}

// activeUniverseName resolves the display name of the chat's universe.
func (m *Manager) activeUniverseName(ctx context.Context, chatID int64) string {
	if m.universes == nil {
		return ""
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return ""
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return ""
	}
	return identity.DisplayName(card.Name)
}

// rosterDisplayNames builds the ordered {{allparty}} / {{allnotuser}}
// expansion list. It includes every roster row with a resolvable name
// (disabled/offstage do not matter); the user row (id 0) resolves to its
// persona character, else the profile name. Rows without a character are
// skipped (they have no name). hasUser reports that the first name is the
// id-0 row.
func (m *Manager) rosterDisplayNames(ctx context.Context, chatID int64) ([]string, bool) {
	rows, err := m.store.ListPartyMembers(ctx, chatID)
	if err != nil || len(rows) == 0 {
		return nil, false
	}
	byID := m.memberNameMap(ctx, chatID)
	profile := m.profileName(ctx)
	out := make([]string, 0, len(rows))
	hasUser := false
	for _, row := range rows {
		if row.ID == 0 {
			name := profile
			if row.Persona > 0 && m.characters != nil {
				if ch, err := m.characters.Get(ctx, row.Persona); err == nil {
					if display := identity.DisplayName(ch.Name); display != "" {
						name = display
					}
				}
			}
			out = append(out, name)
			hasUser = true
			continue
		}
		if name := byID[row.ID]; name != "" {
			out = append(out, name)
		}
	}
	return out, hasUser
}

// rosterNames maps every resolvable roster member id to its display name.
func (m *Manager) rosterNames(ctx context.Context, chatID int64) map[int64]string {
	names := m.memberNameMap(ctx, chatID)
	if len(names) == 0 {
		return nil
	}
	return names
}

// finalMessageRole resolves user.config.chat.final_message_role
// ("user" default, "system" for providers that reject a trailing user
// instruction). Unknown values fall back to the default.
func (m *Manager) finalMessageRole(ctx context.Context) string {
	if m.users == nil {
		return defaultFinalMessageRole
	}
	profile, err := m.users.Get(ctx)
	if err != nil {
		return defaultFinalMessageRole
	}
	cfg, _ := profile.Config["chat"].(map[string]any)
	if role, _ := cfg["final_message_role"].(string); role == "system" {
		return role
	}
	return defaultFinalMessageRole
}

// tokenCounter returns a text→tokens estimator for budget math, or nil
// (rune counting) when no connection can be resolved.
func (m *Manager) tokenCounter(ctx context.Context, chatID int64) func(string) int {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil
	}
	connID, _ := parseInt64(settings[SettingConnection])
	if connID < 1 || m.apis == nil {
		return nil
	}
	rc, err := m.apis.ResolveConnection(ctx, connID)
	if err != nil {
		return nil
	}
	counter, err := tokenizer.ForConnection(rc)
	if err != nil || counter == nil {
		return nil
	}
	return counter.Count
}
