package scroll

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/tokenizer"
)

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

// minHistoryTurns reads scroll.min_history_turns (default 4). This is the
// hard floor of newest logical turns kept verbatim.
func (m *Manager) minHistoryTurns(ctx context.Context) int {
	s := m.scrollSettings(ctx)
	if s.MinHistoryTurns > 0 {
		return s.MinHistoryTurns
	}
	return 4
}

// allocationSettings maps the profile scroll block settings onto the
// allocator thresholds. Values are clamped to sane ranges and min <= max.
func (m *Manager) allocationSettings(ctx context.Context) AllocationSettings {
	s := m.scrollSettings(ctx)
	out := DefaultAllocationSettings
	out.Verbatim = normalizeBlock(BlockLimits{
		MinTokens: s.Blocks.Verbatim.MinTokens,
		MaxTokens: s.Blocks.Verbatim.MaxTokens,
		MinTurns:  s.Blocks.Verbatim.MinTurns,
		MaxTurns:  s.Blocks.Verbatim.MaxTurns,
	}, DefaultAllocationSettings.Verbatim)
	out.Middle = normalizeBlock(BlockLimits{
		MinTokens: s.Blocks.Middle.MinTokens,
		MaxTokens: s.Blocks.Middle.MaxTokens,
		MinTurns:  s.Blocks.Middle.MinTurns,
		MaxTurns:  s.Blocks.Middle.MaxTurns,
	}, DefaultAllocationSettings.Middle)
	return out
}

func normalizeBlock(b, def BlockLimits) BlockLimits {
	if b.MaxTokens <= 0 {
		b.MaxTokens = def.MaxTokens
	}
	if b.MaxTurns <= 0 {
		b.MaxTurns = def.MaxTurns
	}
	b.MinTokens = clampInt(b.MinTokens, 0, 64000)
	b.MaxTokens = clampInt(b.MaxTokens, 512, 64000)
	b.MinTurns = clampInt(b.MinTurns, 0, 64)
	b.MaxTurns = clampInt(b.MaxTurns, 1, 64)
	if b.MinTokens > b.MaxTokens {
		b.MinTokens = b.MaxTokens
	}
	if b.MinTurns > b.MaxTurns {
		b.MinTurns = b.MaxTurns
	}
	return b
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// loreBudget resolves the effective baked-reference cap. The effective cap is
// the smallest non-zero of the absolute token limit and the percentage of the
// target window. A zero result means "no cap".
func (m *Manager) loreBudget(ctx context.Context, targetWindow int) int {
	s := m.scrollSettings(ctx)
	tokens := clampInt(s.Lore.MaxTokens, 0, 64000)
	percent := clampInt(s.Lore.MaxPercent, 0, 80)
	cap := 0
	if tokens > 0 {
		cap = tokens
	}
	if percent > 0 && targetWindow > 0 {
		pct := targetWindow * percent / 100
		if cap == 0 || pct < cap {
			cap = pct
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

// minWindowOf reads ChatOptions.min_window (0 = unset).
func minWindowOf(rc *api.ResolvedConnection) int {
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
	return opts.MinWindow
}

// parseToggles decodes a stored toggle map.
func parseToggles(raw string) map[string]bool {
	out := map[string]bool{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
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
