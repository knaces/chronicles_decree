package scroll

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// hashBlockSequence hashes an explicit ordered block sequence with the request
// rule revision prefix. It is used for profile leading-prefix boundaries.
func hashBlockSequence(blocks []Block, requestRuleRevision string) string {
	h := sha256.New()
	h.Write([]byte("rules:"))
	h.Write([]byte(requestRuleRevision))
	h.Write([]byte{0})
	for _, b := range blocks {
		h.Write([]byte(b.Section))
		h.Write([]byte{0})
		h.Write([]byte(b.Source))
		h.Write([]byte{0})
		h.Write([]byte(b.Text))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// shortHash returns the first 16 bytes of SHA-256 as lowercase hex (32 chars),
// the legacy prompt cache key shortening.
func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}

// markCacheBreak returns blocks with a cache break on the last one. The input
// is copied: engine entries share their block slices.
func markCacheBreak(blocks []Block) []Block {
	if len(blocks) == 0 {
		return blocks
	}
	out := append([]Block(nil), blocks...)
	out[len(out)-1].cacheBreak = true
	return out
}

// markStaticBreaks returns the static section with a cache break at its end,
// so it stays reusable when a rebuild changes the scroll section, and one
// before the baked lore, so the instructions stay reusable when a rebuild
// changes the lore.
func markStaticBreaks(static []Block) []Block {
	out := markCacheBreak(static)
	if n := len(out); n > 1 && out[n-1].Source == SourceLorebookBaked {
		out[n-2].cacheBreak = true
	}
	return out
}

// PromptCacheKey derives the provider prompt cache key from chat and provider
// identity. The provider matches the prefix itself and uses the key to route
// related requests to the same cache, so the key must stay the same while the
// prefix grows and across the surfaces that share it.
func PromptCacheKey(chatID, identity string) string {
	return "cd-" + shortHash(chatID+"|"+identity)
}

type resolvedCache struct {
	TTLSecs            int
	DeathSecs          int
	PreviousResponseID string
	PromptCacheKey     string
	Breakpoints        BreakpointPolicy
}

// resolveBreakpoints normalizes the explicit breakpoint setting. An unset or
// unknown TTL is the short one: the long one doubles the write price.
func resolveBreakpoints(mode, ttl string) BreakpointPolicy {
	out := BreakpointPolicy{Mode: normalizeHintMode(mode), TTL: "5m"}
	if strings.TrimSpace(ttl) == "1h" {
		out.TTL = "1h"
	}
	return out
}

func normalizeHintMode(mode string) string {
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "", "auto":
		return "auto"
	case "on":
		return "on"
	default:
		// "off" and unknown modes fail closed.
		return "off"
	}
}

func resolveCacheConfig(conn ConnectionSnapshot) resolvedCache {
	if conn.Scroll == nil {
		return resolvedCache{
			TTLSecs:            DefaultTTLSeconds,
			DeathSecs:          DefaultDeathSeconds,
			PreviousResponseID: "auto",
			PromptCacheKey:     "auto",
			Breakpoints:        resolveBreakpoints("", ""),
		}
	}
	c := conn.Scroll.Cache
	return resolvedCache{
		TTLSecs:            c.TTLSeconds,
		DeathSecs:          c.DeathSeconds,
		PreviousResponseID: normalizeHintMode(c.PreviousResponseID),
		PromptCacheKey:     normalizeHintMode(c.PromptCacheKey),
		Breakpoints:        resolveBreakpoints(c.Breakpoints, c.BreakpointTTL),
	}
}

func hintModeEnabled(mode string) bool {
	return !strings.EqualFold(strings.TrimSpace(mode), "off")
}

// responseChainEnabled reports whether previous_response_id is sent. Only a
// responses-style API accepts it and every provider protocol is chat- or
// text-completions, so auto stays off and only an explicit on sends it.
func responseChainEnabled(mode string) bool {
	return normalizeHintMode(mode) == "on"
}

func identityResolved(conn ConnectionSnapshot) bool {
	return conn.IdentityResolved && strings.TrimSpace(conn.ProviderIdentity) != ""
}

// ResolveEntryKey resolves the cache entry identity for one window/snapshot/
// connection. Provider identity replaces the connection row id; connection
// scroll config is not part of the key.
func ResolveEntryKey(win Window, snap Snapshot, conn ConnectionSnapshot) (EntryKey, error) {
	if err := ValidateWindow(win); err != nil {
		return EntryKey{}, err
	}
	profile := win.Profile.Normalized()
	surface := NormalizeSurface(win.Surface, profile)
	grouping, err := ResolveGrouping(win, snap.Settings, snap.Scroll, profile)
	if err != nil {
		return EntryKey{}, err
	}
	scope := strings.TrimSpace(win.ScopeID)
	if scope == "" {
		scope = DefaultScopeID(profile)
	}
	identity := conn.ProviderIdentity
	if strings.TrimSpace(identity) == "" && !conn.IdentityResolved {
		identity = "unresolved"
	}
	return EntryKey{
		ChatID:           win.ChatID,
		ProviderIdentity: identity,
		Surface:          surface,
		Grouping:         grouping,
		Profile:          profile,
		ScopeID:          scope,
	}, nil
}
