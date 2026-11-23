package scroll

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/tokenizer"
)

// requestRulesRevision hashes the effective request-side regex inputs
// (card rules, profile rules, per-chat disabled ids). Rule writes invalidate
// Scroll like instruction edits; this revision also changes the provider
// cache key so a transformed request never reuses a stale prefix.
func (m *Manager) requestRulesRevision(ctx context.Context, chatID int64) string {
	h := sha256.New()
	if settings, err := m.store.GetUniverseSettings(ctx, chatID); err == nil {
		h.Write([]byte(settings[chatsettings.RegexDisabled]))
		h.Write([]byte{0})
		if m.universes != nil {
			if card, ok := m.universes.Get(settings[chatsettings.Universe]); ok {
				if raw, err := json.Marshal(card.Regex); err == nil {
					h.Write(raw)
				}
			}
		}
		h.Write([]byte{0})
	}
	if m.users != nil {
		if profile, err := m.users.Get(ctx); err == nil {
			if raw, err := json.Marshal(profile.Config["regex"]); err == nil {
				h.Write(raw)
			}
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

// scrollSettings resolves the profile ScrollCache settings over the
// shipped defaults (user.config.scroll).
func (m *Manager) scrollSettings(ctx context.Context) defaults.Scroll {
	s := defaults.EnsureScroll(m.userDefaults.Scroll)
	if m.users == nil {
		return s
	}
	profile, err := m.users.Get(ctx)
	if err != nil || profile.Config == nil {
		return s
	}
	return defaults.MergeScroll(s, profile.Config["scroll"])
}

func (m *Manager) turnGrouping(ctx context.Context) string {
	return normalizeGrouping(m.scrollSettings(ctx).TurnGrouping)
}

// partyTurnGrouping is the grouping override for the short party and
// universe-party payloads (scroll.party_turn_grouping, default party_rows).
func (m *Manager) partyTurnGrouping(ctx context.Context) string {
	return normalizeGrouping(m.scrollSettings(ctx).PartyTurnGrouping)
}

func normalizeGrouping(mode string) string {
	if mode == GroupPartyRows {
		return GroupPartyRows
	}
	return GroupFullRound
}

// clampInt clamps v into [lo, hi].
func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// loreBudget resolves the effective LORE_BUDGET ceiling (never the actual
// LB usage). The effective cap is the smallest non-zero of the absolute token
// limit and the percentage of MCW. A zero result means "no cap".
func (m *Manager) loreBudget(ctx context.Context, mcw int) int {
	s := m.scrollSettings(ctx)
	tokens := clampInt(s.Budget.LoreTokens, 0, 64000)
	percent := clampInt(s.Budget.LorePercent, 0, 80)
	cap := 0
	if tokens > 0 {
		cap = tokens
	}
	if percent > 0 && mcw > 0 {
		pct := mcw * percent / 100
		if cap == 0 || pct < cap {
			cap = pct
		}
	}
	return cap
}

// allowLoreOverage reports whether lore above the ceiling is kept (and charged
// to AT) instead of trimmed. Per-entry ignore_budget always overrides.
func (m *Manager) allowLoreOverage(ctx context.Context) bool {
	return m.scrollSettings(ctx).Budget.AllowLoreOverage
}

// loreRenderCap is the cap passed to the renderers: -1 (uncapped) when
// overage is allowed or the configured ceiling is zero, else the ceiling.
func (m *Manager) loreRenderCap(ctx context.Context, mcw int) int {
	if m.allowLoreOverage(ctx) {
		return -1
	}
	if cap := m.loreBudget(ctx, mcw); cap > 0 {
		return cap
	}
	return -1
}

// transientLoreBudget is the sub-cap for transient/probability references.
func (m *Manager) transientLoreBudget(ctx context.Context, mcw int) int {
	total := m.loreBudget(ctx, mcw)
	if total <= 0 {
		return -1
	}
	pct := clampInt(m.scrollSettings(ctx).Budget.LoreTransientPercent, 0, 100)
	if pct <= 0 {
		pct = 40
	}
	return total * pct / 100
}

// loreTransientCap is the transient cap after baked usage while preserving the
// total LORE_BUDGET ceiling. -1 means uncapped (overage allowed or no ceiling).
func (m *Manager) loreTransientCap(ctx context.Context, mcw, bakedUsed int) int {
	if m.allowLoreOverage(ctx) {
		return -1
	}
	total := m.loreBudget(ctx, mcw)
	cap := m.transientLoreBudget(ctx, mcw)
	if total > 0 {
		remaining := total - bakedUsed
		if remaining < 0 {
			remaining = 0
		}
		if cap < 0 || cap > remaining {
			cap = remaining
		}
	}
	return cap
}

// loreAppendCap is the budget for living appends between rebuilds. It is
// layered on the global LORE_BUDGET: the configured sides choose the cap, and
// the remaining global room after build lore is a hard upper bound. -1 means
// uncapped (no global ceiling and no configured side).
func (m *Manager) loreAppendCap(ctx context.Context, mcw, buildUsed int) int {
	s := m.scrollSettings(ctx)
	total := m.loreBudget(ctx, mcw)
	tokens := clampInt(s.Budget.LoreAppendTokens, 0, 64000)
	percent := clampInt(s.Budget.LoreAppendPercent, 0, 100)
	cap := -1
	if tokens > 0 {
		cap = tokens
	}
	if percent > 0 && total > 0 {
		pct := total * percent / 100
		if cap < 0 || pct < cap {
			cap = pct
		}
	}
	if total > 0 {
		remaining := total - buildUsed
		if remaining < 0 {
			remaining = 0
		}
		if cap < 0 || cap > remaining {
			cap = remaining
		}
	}
	return cap
}

// resolveConnection resolves a connection id from settings (nil when
// unset/unresolvable).
func resolveConnection(ctx context.Context, m *Manager, connRaw string) *api.ResolvedConnection {
	if m.apis == nil {
		return nil
	}
	id, err := strconv.ParseInt(connRaw, 10, 64)
	if err != nil || id < 1 {
		return nil
	}
	rc, err := m.apis.ResolveConnection(ctx, id)
	if err != nil {
		return nil
	}
	return &rc
}

// counterFor builds the tokenizer for a resolved connection.
func counterFor(rc *api.ResolvedConnection) tokenizer.Counter {
	counter, err := tokenizer.ForConnection(*rc)
	if err != nil {
		return nil
	}
	return counter
}

// contextSizeOf reads ChatOptions.context_size (0 = unset/unlimited).
func contextSizeOf(rc *api.ResolvedConnection) int {
	raw, ok := rc.Params[api.SectionChat]
	if !ok || raw == nil {
		return 0
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return 0
	}
	var opts api.ChatOptions
	if err := json.Unmarshal(b, &opts); err != nil {
		return 0
	}
	return opts.ContextSize
}

// parseToggles decodes a stored toggle map.
func parseToggles(raw string) map[string]bool {
	return chatsettings.ParseToggles(raw)
}

// enabled resolves a toggle override against the default.
func enabled(overrides map[string]bool, name string, def bool) bool {
	if v, ok := overrides[name]; ok {
		return v
	}
	return def
}

// promptbookRefs extracts user-supplied promptbook references from the
// profile config (config.promptbook: ["name", ...]). Tolerant of junk.
func promptbookRefs(config map[string]any) []string {
	raw, ok := config["promptbook"]
	if !ok || raw == nil {
		return nil
	}
	switch v := raw.(type) {
	case []string:
		return v
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}

// chatPromptRefs reads the chat-scoped promptbook refs JSON array
// stored by the chat session manager. Malformed values are ignored.
func chatPromptRefs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var refs []string
	if err := json.Unmarshal([]byte(raw), &refs); err != nil {
		return nil
	}
	return refs
}

// Setting keys shared with chat through chatsettings (scroll cannot
// import chat).
const (
	SettingTogglesKey           = chatsettings.TogglesInstructions
	SettingPostTogglesKey       = chatsettings.TogglesPostInstructions
	SettingPromptbookTogglesKey = chatsettings.TogglesPromptbook
	SettingPromptbookRefsKey    = chatsettings.PromptbookRefs
)
