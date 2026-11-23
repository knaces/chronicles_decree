package chat

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/textmatch"
)

// partyTurnCounts is the cadence input for turn-counter triggers.
type partyTurnCounts struct {
	Universe int
	Round    int
	Any      int
}

func partyTurnCountsFor(turns []storage.ChatTurn) partyTurnCounts {
	counts := partyTurnCounts{Any: len(turns)}
	for _, turn := range turns {
		if turn.Role == "user" {
			counts.Round++
		}
		if turn.Role == "assistant" && turn.Member == nil && turn.Origin != "party" {
			counts.Universe++
		}
	}
	return counts
}

func (c partyTurnCounts) basis(name string) int {
	switch name {
	case PartyTurnBasisUniverse:
		return c.Universe
	case PartyTurnBasisRound:
		return c.Round
	default:
		return c.Any
	}
}

// partyKeywordHit reports whether any keyword-class trigger matches the
// latest reply. A future score trigger belongs in the same class.
func partyKeywordHit(cfg PartyConfig, reply string) bool {
	if cfg.Triggers == nil {
		return false
	}
	if keywords := cfg.Triggers.Keywords; keywords != nil && textmatch.Keywords(reply, keywords.Keywords, false) {
		return true
	}
	if toggle := cfg.Triggers.Toggle; toggle != nil && textmatch.Keywords(reply, toggle.Keywords, false) {
		return true
	}
	return false
}

// partyToggleActive reports whether a toggled keyword trigger is currently on.
func partyToggleActive(cfg PartyConfig) bool {
	return cfg.Triggers != nil && cfg.Triggers.Toggle != nil && cfg.Triggers.Toggle.Active
}

// partyEntersScene resolves whether a member can react this turn and, in
// sticky mode, brings a keyword-matched or actively-toggled member back
// onstage. Normal mode ignores presence entirely. The second return value
// reports whether state.present changed and needs persisting.
func partyEntersScene(mode string, cfg *PartyConfig, reply string) (bool, bool) {
	if mode != PartyTriggerModeSticky {
		return true, false
	}
	if partyPresent(*cfg) {
		return true, false
	}
	if !partyKeywordHit(*cfg, reply) && !partyToggleActive(*cfg) {
		return false, false
	}
	setPartyPresent(cfg, true)
	return true, true
}

// setPartyPresent writes state.present without dropping other state keys.
func setPartyPresent(cfg *PartyConfig, present bool) {
	if cfg.State == nil {
		cfg.State = map[string]any{}
	}
	cfg.State["present"] = present
}

// resolvePartyToggle activates a toggled trigger when its keywords appear.
// It returns true when the active state changed and needs persisting.
func resolvePartyToggle(cfg *PartyConfig, reply string) bool {
	if cfg.Triggers == nil || cfg.Triggers.Toggle == nil {
		return false
	}
	toggle := cfg.Triggers.Toggle
	if toggle.Active || !textmatch.Keywords(reply, toggle.Keywords, false) {
		return false
	}
	toggle.Active = true
	return true
}

// partyTriggerFires ORs every concurrent trigger. A member with no trigger
// set (fresh/empty config) defaults to speaking on every turn.
func partyTriggerFires(cfg PartyConfig, counts partyTurnCounts, reply string, rand func() float64) bool {
	triggers := cfg.Triggers
	if triggers == nil {
		return true
	}
	if turn := triggers.Turn; turn != nil && turn.Every > 0 {
		count := counts.basis(turn.Basis)
		if count > 0 && (turn.Every == 1 || count%turn.Every == 0) {
			return true
		}
	}
	if prob := triggers.Probability; prob != nil && prob.Chance > 0 && rand() < prob.Chance {
		return true
	}
	if keywords := triggers.Keywords; keywords != nil && textmatch.Keywords(reply, keywords.Keywords, false) {
		return true
	}
	if toggle := triggers.Toggle; toggle != nil && toggle.Active {
		return true
	}
	return false
}

// setPartyToggleActive persists the toggled-trigger state without dropping
// unknown config keys.
func (m *Manager) setPartyToggleActive(ctx context.Context, chatID int64, row storage.PartyMember, active bool) error {
	return m.mutatePartyConfig(ctx, chatID, row.ID, func(raw map[string]any) {
		nestedMap(nestedMap(raw, "triggers"), "toggle")["active"] = active
	})
}

// setPartyPresent persists the sticky onstage/offstage state.
func (m *Manager) setPartyPresent(ctx context.Context, chatID, memberID int64, present bool) error {
	return m.mutatePartyConfig(ctx, chatID, memberID, func(raw map[string]any) {
		nestedMap(raw, "state")["present"] = present
	})
}

// recordLastSpoke marks when a turn-based member last spoke.
func (m *Manager) recordLastSpoke(ctx context.Context, chatID int64, row storage.PartyMember, turn int64) error {
	return m.mutatePartyConfig(ctx, chatID, row.ID, func(raw map[string]any) {
		nestedMap(raw, "state")["last_spoke_turn"] = turn
	})
}

func partyConfigMap(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out
}

// mutatePartyConfig re-reads one roster row under the chat lock, applies fn
// to its current config, and persists the whole blob. Re-reading (rather
// than writing a snapshot taken before generation) is what stops a UI
// trigger toggle and an in-flight generation from clobbering each other.
func (m *Manager) mutatePartyConfig(ctx context.Context, chatID, memberID int64, fn func(raw map[string]any)) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	row, err := m.store.GetPartyMember(ctx, chatID, memberID)
	if err != nil {
		return err
	}
	raw := partyConfigMap(row.Config)
	fn(raw)
	b, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	return m.store.PutPartyMember(ctx, chatID, storage.PartyMember{
		ID: row.ID, Persona: row.Persona, Config: string(b),
	})
}

// nestedMap returns raw[key] as a map, creating it when absent so callers
// can write one field without rebuilding the object.
func nestedMap(raw map[string]any, key string) map[string]any {
	child, _ := raw[key].(map[string]any)
	if child == nil {
		child = map[string]any{}
		raw[key] = child
	}
	return child
}

func lastSpoke(cfg PartyConfig) int64 {
	if cfg.State == nil {
		return 0
	}
	switch v := cfg.State["last_spoke_turn"].(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	}
	return 0
}

// partyPresent resolves state.present (default true). Sticky-mode OFFSTAGE
// clears it; normal mode ignores it.
func partyPresent(cfg PartyConfig) bool {
	if cfg.State == nil {
		return true
	}
	if v, ok := cfg.State["present"].(bool); ok {
		return v
	}
	return true
}
