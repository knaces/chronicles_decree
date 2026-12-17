package provider

import (
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/tokenizer"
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

// ScrollConnectionSnapshot maps a resolved provider connection snapshot to the
// scroll engine's connection view: identity (empty key -> unresolved), context
// size, tokenizer counter (nil stays an untyped nil Tokenizer), and scroll
// budget/cache override. An absent/empty Scroll block uses a copy of fallback
// (nil leaves scroll engine defaults); a non-empty block decodes as the full
// override and malformed/unknown fields error. CacheHints is not consumed here:
// scroll's cache lifecycle comes from the connection scroll cache block and
// its shipped fallback only.
func ScrollConnectionSnapshot(snap ConnectionSnapshot, fallback *scroll.ConnectionScroll) (scroll.ConnectionSnapshot, error) {
	out := scroll.ConnectionSnapshot{
		ID:               snap.ID,
		ProviderIdentity: snap.ProviderIdentityKey,
		IdentityResolved: strings.TrimSpace(snap.ProviderIdentityKey) != "",
		ContextSize:      snap.ContextSize,
	}
	if snap.Counter != nil {
		out.Tokenizer = scrollCounterAdapter{counter: snap.Counter}
	}
	override, err := decodeConnectionScroll(snap.Scroll)
	if err != nil {
		return scroll.ConnectionSnapshot{}, err
	}
	switch {
	case override != nil:
		out.Scroll = override
	case fallback != nil:
		copied := *fallback
		out.Scroll = &copied
	}
	return out, nil
}
