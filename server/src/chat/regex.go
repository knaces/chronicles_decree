// Regex + macro wiring: compile user.config.regex rules and expand
// context tokens at the chat boundary.
package chat

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/src/identity"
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

// userDisplayName resolves {{user}}: the chat's user-row persona when one
// is selected, else the profile name.
func (m *Manager) userDisplayName(ctx context.Context, chatID int64) string {
	if m.characters != nil {
		if rows, err := m.store.ListPartyMembers(ctx, chatID); err == nil {
			for _, row := range rows {
				if row.ID != 0 || row.Persona < 1 {
					continue
				}
				if ch, err := m.characters.Get(ctx, row.Persona); err == nil {
					if display := identity.DisplayName(ch.Name); display != "" {
						return display
					}
				}
			}
		}
	}
	return m.profileName(ctx)
}

// regexEngine compiles the active card's rules first, then the user rule
// set. {{user}} and {{self}} are expanded; invalid rules are skipped.
func (m *Manager) regexEngine(ctx context.Context, chatID int64) *regex.Engine {
	var rules []regex.Rule
	self := ""
	if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
		if m.universes != nil {
			if card, ok := m.universes.Get(settings[SettingUniverse]); ok {
				rules = append(rules, card.Regex...)
				self = identity.DisplayName(card.Name)
			}
		}
	}
	if m.users != nil {
		if profile, err := m.users.Get(ctx); err == nil {
			rules = append(rules, regexRulesFromConfig(profile.Config)...)
		}
	}
	engine, _ := regex.CompileMacros(rules, m.userDisplayName(ctx, chatID), self)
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
// expands {{user}}. Commands are discarded; use applyOutboundCommands on a
// path that should execute them.
func (m *Manager) applyOutbound(ctx context.Context, chatID int64, text, channel string) string {
	out, _ := m.applyOutboundCommands(ctx, chatID, text, channel)
	return out
}

// applyOutboundCommands transforms visible model output for one flow channel
// and returns the commands carried by matching rules.
func (m *Manager) applyOutboundCommands(ctx context.Context, chatID int64, text, channel string) (string, []regex.Command) {
	out, commands := m.regexEngine(ctx, chatID).ApplyOutbound(text, channel)
	return macros.ExpandUser(out, m.userDisplayName(ctx, chatID)), commands
}

// runInboundCommands scans the new user prompt for inbound command rules.
// The new prompt enters the universe-to-user channel; it runs once at send
// time (not on prompt rebuilds) and anchors any image to that user turn.
func (m *Manager) runInboundCommands(ctx context.Context, chatID int64, text string, turnID int64) {
	commands := m.regexEngine(ctx, chatID).Commands(
		text, regex.InboundUniverseToUser, regex.ScopeHistory, 0)
	m.runRegexCommands(ctx, chatID, &turnID, commands)
}
