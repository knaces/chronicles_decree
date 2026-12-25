package provider

import (
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/tokenizer"
	vals "chronicles-decree/server/internal/values"
)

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
	data, err := json.Marshal(raw)
	if err != nil {
		return nil, apperr.Validation("invalid connection scroll", err.Error())
	}
	var out scroll.ConnectionScroll
	if err := decodeStrict(data, &out, "connection scroll"); err != nil {
		return nil, err
	}
	return &out, nil
}

// defaultOutputReserveShare is the part of the window (one in this many) kept
// free for a reply with no size set.
const defaultOutputReserveShare = 4

// outputReserve is the window space the prompt leaves for the reply: the
// configured max_tokens, or a quarter of the window when unset, less when the
// model cannot answer with that much. It is never sent as a limit, and it only
// depends on the connection and its model, so it does not move between turns.
func outputReserve(snap ConnectionSnapshot) int {
	if limit, ok := vals.IntValue(snap.Options["max_tokens"]); ok && limit > 0 {
		return limit
	}
	reserve := snap.ContextSize / defaultOutputReserveShare
	if snap.ModelMaxOutput > 0 {
		reserve = min(reserve, snap.ModelMaxOutput)
	}
	return reserve
}

// ScrollConnectionSnapshot maps a resolved provider connection snapshot to the
// scroll engine's connection view: identity (empty key -> unresolved), context
// size, tokenizer counter (nil stays an untyped nil Tokenizer), and scroll
// budget/cache override. The Scroll block is laid over fallback key by key, so
// a key it leaves out keeps the fallback value (nil fallback leaves scroll
// engine defaults); malformed/unknown fields error. Cache lifecycle comes solely
// from the connection scroll cache block and its shipped profile fallback.
func ScrollConnectionSnapshot(snap ConnectionSnapshot, fallback *scroll.ConnectionScroll) (scroll.ConnectionSnapshot, error) {
	out := scroll.ConnectionSnapshot{
		ID:               snap.ID,
		ProviderIdentity: snap.ProviderIdentityKey,
		IdentityResolved: strings.TrimSpace(snap.ProviderIdentityKey) != "",
		ContextSize:      snap.ContextSize,
		OutputReserve:    outputReserve(snap),
	}
	if snap.Counter != nil {
		out.Tokenizer = scrollCounterAdapter{counter: snap.Counter}
	}
	block := snap.Scroll
	if fallback != nil {
		base, err := scrollBlock(*fallback)
		if err != nil {
			return scroll.ConnectionSnapshot{}, err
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
