package provider

import (
	"context"
	"encoding/json"
	"maps"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/tokenizer"
)

// withoutRetired is a stored scroll block without the retired budget keys.
// Exported connections still carry them.
func withoutRetired(raw map[string]any) map[string]any {
	budget, ok := raw["budget"].(map[string]any)
	if !ok {
		return raw
	}
	out := maps.Clone(raw)
	out["budget"] = scroll.WithoutRetiredBudgetKeys(budget)
	return out
}

// withOwnBudget is a connection scroll block that says how it splits the
// prompt itself. One without a mode takes what Settings has in force now, so a
// later change there leaves the connection as it is.
func (m *Manager) withOwnBudget(ctx context.Context, connType string, raw map[string]any) (map[string]any, error) {
	own, _ := raw["budget"].(map[string]any)
	if connType != "chat" || m.ScrollDefaults == nil || own["mode"] != nil {
		return raw, nil
	}
	fallback, err := m.ScrollDefaults(ctx)
	if err != nil || fallback == nil {
		return raw, err
	}
	budget := scroll.ScrollBudgetConfig{
		Mode:   scroll.NormalizedBudgetMode(fallback.Budget.Mode),
		Preset: scroll.NormalizedBudgetPreset(fallback.Budget.Preset),
	}
	if budget.Mode == "advanced" {
		budget = fallback.Budget
	}
	base, err := scrollBlock(scroll.ConnectionScroll{Budget: budget})
	if err != nil {
		return nil, err
	}
	out := maps.Clone(raw)
	if out == nil {
		out = map[string]any{}
	}
	defaults, _ := base["budget"].(map[string]any)
	out["budget"] = config.Merge(defaults, own)
	return out, nil
}

type scrollCounterAdapter struct {
	counter tokenizer.Counter
}

func (a scrollCounterAdapter) Count(text string) int { return a.counter.Count(text) }
func (a scrollCounterAdapter) Encoding() string      { return a.counter.Encoding() }

var _ scroll.Tokenizer = scrollCounterAdapter{}

// decodeConnectionScroll decodes the connection scroll override block
// (budget/cache) from the stored scroll_json object. Strict decode rejects
// unknown fields and wrong types; empty/nil means no override (shipped
// fallback applies).
func decodeConnectionScroll(raw map[string]any) (*scroll.ConnectionScroll, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	data, err := json.Marshal(withoutRetired(raw))
	if err != nil {
		return nil, apperr.Validation("invalid connection scroll", err.Error())
	}
	var out scroll.ConnectionScroll
	if err := decodeStrict(data, &out, "connection scroll"); err != nil {
		return nil, err
	}
	return &out, nil
}

// replyBuffer is the room kept out of a model's window for the answer, because
// many models count prompt and reply together: 4096 tokens, or an eighth of a
// small window.
func replyBuffer(window int) int {
	return min(4096, window/8)
}

// UsableContext is the most that may be sent with this connection: its context
// size, held the reply buffer under the model's window when that is known.
func (s ConnectionSnapshot) UsableContext() int {
	return heldTo(s.ContextSize, s.inputLimit())
}

// inputLimit is the most the model takes beside a reply; 0 when not known.
func (s ConnectionSnapshot) inputLimit() int {
	return s.ModelWindow - replyBuffer(s.ModelWindow)
}

// heldTo is a size held to a limit; a limit of 0 is not known and holds nothing.
func heldTo(size, limit int) int {
	if limit <= 0 {
		return size
	}
	return min(size, limit)
}

// ScrollConnectionSnapshot maps a resolved provider connection snapshot to the
// scroll engine's connection view: identity (empty key -> unresolved), context
// size, tokenizer counter (nil stays an untyped nil Tokenizer), and scroll
// budget/cache override. The Scroll block is laid over fallback key by key, so
// a cache key it leaves out keeps the fallback value (nil fallback leaves scroll
// engine defaults); the budget falls back only while the block names no mode; malformed/unknown fields error. Cache lifecycle comes solely
// from the connection scroll cache block and its shipped profile fallback.
func ScrollConnectionSnapshot(snap ConnectionSnapshot, fallback *scroll.ConnectionScroll) (scroll.ConnectionSnapshot, error) {
	out := scroll.ConnectionSnapshot{
		ID:               snap.ID,
		ProviderIdentity: snap.ProviderIdentityKey,
		IdentityResolved: strings.TrimSpace(snap.ProviderIdentityKey) != "",
		ContextSize:      snap.ContextSize,
		InputLimit:       snap.inputLimit(),
	}
	if snap.Counter != nil {
		out.Tokenizer = scrollCounterAdapter{counter: snap.Counter}
	}
	block := snap.Scroll
	if fallback != nil {
		base, err := scrollBlock(scroll.ConnectionScroll{Budget: fallback.Budget.InForce(), Cache: fallback.Cache})
		if err != nil {
			return scroll.ConnectionSnapshot{}, err
		}
		if own, _ := snap.Scroll["budget"].(map[string]any); own["mode"] != nil {
			delete(base, "budget") // it splits the prompt itself
		}
		block = config.Merge(base, snap.Scroll)
	}
	resolved, err := decodeConnectionScroll(block)
	if err != nil {
		return scroll.ConnectionSnapshot{}, err
	}
	out.Scroll = resolved
	return out, nil
}

// scrollBlock is a connection scroll block in its stored form.
func scrollBlock(value scroll.ConnectionScroll) (map[string]any, error) {
	data, err := json.Marshal(map[string]any{"budget": value.Budget, "cache": value.Cache})
	if err != nil {
		return nil, apperr.Internal(err)
	}
	var out map[string]any
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, apperr.Internal(err)
	}
	return out, nil
}
