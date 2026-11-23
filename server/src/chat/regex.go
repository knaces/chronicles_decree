// Regex + macro wiring: compile the profile/card rule set and expand
// context tokens at the chat boundary.
package chat

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/chatsettings"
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

// regexRuleSet merges the active card's rules first, then the profile rule
// set, and drops the chat's disabled ids. The card display name feeds
// {{self}}.
func (m *Manager) regexRuleSet(ctx context.Context, chatID int64) (regex.RuleSet, string) {
	var set regex.RuleSet
	self := ""
	if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
		if m.universes != nil {
			if card, ok := m.universes.Get(settings[SettingUniverse]); ok {
				set = regex.Merge(set, card.Regex)
				self = identity.DisplayName(card.Name)
			}
		}
	}
	if m.users != nil {
		if profile, err := m.users.Get(ctx); err == nil {
			set = regex.Merge(set, regexRulesFromConfig(profile.Config))
		}
	}
	return set.WithoutDisabled(m.regexDisabled(ctx, chatID)), self
}

// regexEngine compiles the active merged rule set. {{user}} and {{self}} are
// expanded; invalid rules are skipped.
func (m *Manager) regexEngine(ctx context.Context, chatID int64) *regex.Engine {
	set, self := m.regexRuleSet(ctx, chatID)
	engine, _ := regex.CompileSet(set, m.userDisplayName(ctx, chatID), self)
	return engine
}

// regexRulesFromConfig extracts user.config.regex (two-section rule set,
// tolerant of junk). The pre-release shape is not migrated.
func regexRulesFromConfig(config map[string]any) regex.RuleSet {
	raw, ok := config["regex"]
	if !ok || raw == nil {
		return regex.RuleSet{}
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return regex.RuleSet{}
	}
	var set regex.RuleSet
	if err := json.Unmarshal(b, &set); err != nil {
		return regex.RuleSet{}
	}
	return set
}

// regexDisabled reads the per-chat disabled rule ids (chat DB).
func (m *Manager) regexDisabled(ctx context.Context, chatID int64) []string {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil
	}
	raw := strings.TrimSpace(settings[chatsettings.RegexDisabled])
	if raw == "" {
		return nil
	}
	var ids []string
	if err := json.Unmarshal([]byte(raw), &ids); err != nil {
		return nil
	}
	return ids
}

// applyResponse transforms generated text for one from-provider target before
// storage, then expands {{user}}. The returned commands are executed by the
// caller.
func (m *Manager) applyResponse(ctx context.Context, chatID int64, text, target string) (string, []regex.Command) {
	out, commands := m.regexEngine(ctx, chatID).ApplyResponse(text, target)
	return macros.ExpandUser(out, m.userDisplayName(ctx, chatID)), commands
}

// runInboundCommands scans the new user prompt for request-side command rules.
// The new prompt is the newest history turn (age 0); it runs once at send time
// (not on prompt rebuilds) and anchors any command to that user turn.
func (m *Manager) runInboundCommands(ctx context.Context, chatID int64, text string, turnID int64) {
	commands := m.regexEngine(ctx, chatID).CommandsRequest(
		text, regex.TargetUserMessage, regex.GroupHistory, 0)
	replyCtx := action.ReplyContext{OwnerKind: "user", TargetKind: "universe"}
	m.runRegexCommands(ctx, chatID, &turnID, "", commands, replyCtx)
}
