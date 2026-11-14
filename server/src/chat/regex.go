// Regex + macro wiring: merge universe rules with user.config.regex and
// expand context tokens at the chat boundary.
package chat

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/regex"
)

// profileName returns the local profile name (default "User").
func (m *Manager) profileName(ctx context.Context) string {
	if m.users != nil {
		if profile, err := m.users.Get(ctx); err == nil && profile.Name != "" {
			return profile.Name
		}
	}
	return macros.DefaultUser
}

// regexEngine compiles the merged rule set for one chat. {{user}} is
// expanded in find/replace; invalid rules are skipped.
func (m *Manager) regexEngine(ctx context.Context, chatID int64) *regex.Engine {
	var rules []regex.Rule
	if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil && m.universes != nil {
		if card, ok := m.universes.Get(settings[SettingUniverse]); ok {
			rules = append(rules, card.Regex...)
		}
	}
	if m.users != nil {
		if profile, err := m.users.Get(ctx); err == nil {
			rules = append(rules, regexRulesFromConfig(profile.Config)...)
		}
	}
	engine, _ := regex.CompileUser(rules, m.profileName(ctx))
	return engine
}

// regexRulesFromConfig extracts user.config.regex (tolerant of junk).
func regexRulesFromConfig(config map[string]any) []regex.Rule {
	raw, ok := config["regex"]
	if !ok || raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	var rules []regex.Rule
	if err := json.Unmarshal(b, &rules); err != nil {
		return nil
	}
	return rules
}

// applyOutbound transforms visible model output before storage, then
// expands {{user}}.
func (m *Manager) applyOutbound(ctx context.Context, chatID int64, text string) string {
	text = m.regexEngine(ctx, chatID).Apply(text, regex.DirectionOutbound)
	return macros.ExpandUser(text, m.profileName(ctx))
}
