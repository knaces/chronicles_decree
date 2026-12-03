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
	"chronicles-decree/server/src/compressor"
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

// profileScroll returns the materialized profile Scroll settings (grouping and
// lore budget). Budget and cache lifecycle are connection-owned and never read
// from this block.
func (m *Manager) profileScroll(ctx context.Context) defaults.Scroll {
	if m.users == nil {
		return m.userDefaults.Scroll
	}
	profile, err := m.users.Get(ctx)
	if err != nil || profile.Config == nil {
		return m.userDefaults.Scroll
	}
	return m.profileScrollFromConfig(profile.Config)
}

// profileScrollFromConfig decodes user.config.scroll against the shipped
// fallback. An explicit 0 keeps its documented meaning (uncapped/disabled).
func (m *Manager) profileScrollFromConfig(config map[string]any) defaults.Scroll {
	fallback := m.userDefaults.Scroll
	if config == nil {
		return fallback
	}
	raw, ok := config["scroll"]
	if !ok || raw == nil {
		return fallback
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		return fallback
	}
	var stored defaults.Scroll
	if err := json.Unmarshal(encoded, &stored); err != nil {
		return fallback
	}
	return stored
}

// connectionScroll selects the connection-owned budget/cache. A nil connection
// block means the shipped connection.scroll block; there is no profile budget
// fallback.
func (m *Manager) connectionScroll(rc *api.ResolvedConnection) defaults.ConnectionScroll {
	if rc != nil && rc.Scroll != nil {
		return *rc.Scroll
	}
	return m.connectionDefaults
}

// connectionScrollAt resolves the engine's connection and returns its Scroll
// block. A missing/unresolvable connection uses the shipped block.
func (m *Manager) connectionScrollAt(ctx context.Context, connID int64) defaults.ConnectionScroll {
	if connID > 0 && m.apis != nil {
		if rc, err := m.apis.ResolveConnection(ctx, connID); err == nil {
			return m.connectionScroll(&rc)
		}
	}
	return m.connectionDefaults
}

// effectiveBudget composes the planner input at request time: connection budget
// + profile lore + the compression profile. It is never stored.
func (m *Manager) effectiveBudget(ctx context.Context, rc *api.ResolvedConnection) defaults.Budget {
	profile := m.profileScroll(ctx)
	compression := compressor.ProfileBalanced
	if m.users != nil {
		if record, err := m.users.Get(ctx); err == nil {
			profile = m.profileScrollFromConfig(record.Config)
			compression = compressor.ProfileFromConfig(record.Config)
		}
	}
	return effectiveBudgetFor(m.connectionScroll(rc), profile, compression)
}

// effectiveBudgetFor is the pure composition used where the profile is already
// in hand.
func effectiveBudgetFor(conn defaults.ConnectionScroll, profile defaults.Scroll, compression string) defaults.Budget {
	b := conn.Budget
	cfg := defaults.Budget{
		Mode:                 b.Mode,
		Preset:               b.Preset,
		Compression:          compression,
		RebuildTurns:         b.RebuildTurns,
		CurrentTurnTokens:    b.CurrentTurnTokens,
		CurrentTurnPercent:   b.CurrentTurnPercent,
		RecentRounds:         b.RecentRounds,
		LoreTokens:           profile.Lore.Tokens,
		LorePercent:          profile.Lore.Percent,
		LoreTransientPercent: profile.Lore.TransientPercent,
		LoreAppendTokens:     profile.Lore.AppendTokens,
		LoreAppendPercent:    profile.Lore.AppendPercent,
		AllowLoreOverage:     profile.Lore.AllowOverage,
		Shares:               b.Shares,
		RampMin:              b.RampMin,
		RampMax:              b.RampMax,
	}
	if cfg.Compression == "" {
		cfg.Compression = compressor.ProfileBalanced
	}
	return defaults.EnsureBudget(cfg)
}

func (m *Manager) turnGrouping(ctx context.Context) string {
	return normalizeGrouping(m.profileScroll(ctx).TurnGrouping)
}

// partyTurnGrouping is the grouping override for the short party and
// universe-party payloads (scroll.party_turn_grouping, default party_rows).
func (m *Manager) partyTurnGrouping(ctx context.Context) string {
	return normalizeGrouping(m.profileScroll(ctx).PartyTurnGrouping)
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
// LB usage). The preview shares LoreBudgetFor, so the inspector number cannot
// diverge from what the engine enforces.
func (m *Manager) loreBudget(ctx context.Context, mcw int) int {
	return LoreBudgetFor(mcw, loreBudgetConfig(m.profileScroll(ctx).Lore))
}

// loreBudgetConfig maps the profile lore leaves onto the planner's lore inputs
// without importing the connection budget.
func loreBudgetConfig(l defaults.LoreBudget) defaults.Budget {
	return defaults.Budget{LoreTokens: l.Tokens, LorePercent: l.Percent}
}

// allowLoreOverage reports whether lore above the ceiling is kept (and charged
// to AT) instead of trimmed. Per-entry ignore_budget always overrides.
func (m *Manager) allowLoreOverage(ctx context.Context) bool {
	return m.profileScroll(ctx).Lore.AllowOverage
}

// loreTransientCap is the lore room left for regular transient entries after
// baked usage (and living appends on an append pull). IgnoreBudget entries are
// always kept, so the renderer pulls them first and fits regular entries in
// what remains. The transient percentage is a soft split, not a hard cap.
// -1 means uncapped (overage allowed or no ceiling).
func (m *Manager) loreTransientCap(ctx context.Context, mcw, bakedUsed, appendUsed int) int {
	if m.allowLoreOverage(ctx) {
		return -1
	}
	total := m.loreBudget(ctx, mcw)
	if total <= 0 {
		return -1
	}
	remaining := total - bakedUsed - appendUsed
	if remaining < 0 {
		remaining = 0
	}
	return remaining
}

// loreAppendCap is the budget for regular living appends between rebuilds.
// In trim mode it is layered on the global ceiling: the configured sides
// choose the cap, and the remaining room after build lore is a hard upper
// bound. In overage mode the configured sides are the only limit (or -1 when
// none is configured), because allowed overage is charged to AT at the next
// rebuild instead of being trimmed.
func (m *Manager) loreAppendCap(ctx context.Context, mcw, buildUsed int) int {
	s := m.profileScroll(ctx)
	total := m.loreBudget(ctx, mcw)
	tokens := clampInt(s.Lore.AppendTokens, 0, 64000)
	percent := clampInt(s.Lore.AppendPercent, 0, 100)
	cap := -1
	if tokens > 0 {
		cap = tokens
	}
	if percent > 0 {
		// The append budget is a share of the lore ceiling. With the ceiling
		// uncapped (explicit 0/0), fall back to MCW so the budget always
		// exists: appends are a bounded, soft block, never unlimited.
		base := total
		if base <= 0 {
			base = mcw
		}
		pct := base * percent / 100
		if cap < 0 || pct < cap {
			cap = pct
		}
	}
	if cap < 0 {
		cap = 0
	}
	if m.allowLoreOverage(ctx) {
		return cap
	}
	if total > 0 {
		remaining := total - buildUsed
		if remaining < 0 {
			remaining = 0
		}
		if cap > remaining {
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
	if rc == nil {
		return 0
	}
	return rc.ChatOptions().ContextSize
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
