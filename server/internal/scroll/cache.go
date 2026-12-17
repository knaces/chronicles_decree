package scroll

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// PrefixHash hashes the stable prefix blocks (static + scroll sections) plus
// the request-rule revision. Each record contributes (section, source, text)
// separated by NUL; transient, action writer, volatile turns, extension state,
// post instructions, and main are excluded.
func PrefixHash(blocks []Block, requestRuleRevision string) string {
	prefix := make([]Block, 0, len(blocks))
	for _, b := range blocks {
		if b.Section == SectionStatic || b.Section == SectionScroll {
			prefix = append(prefix, b)
		}
	}
	return hashBlockSequence(prefix, requestRuleRevision)
}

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

// PromptCacheKey derives the provider prompt cache key from chat, provider
// identity, and the prefix hash. Empty prefix hash yields an empty key.
func PromptCacheKey(chatID, identity, prefixHash string) string {
	if strings.TrimSpace(prefixHash) == "" {
		return ""
	}
	return "cd-" + shortHash(chatID+"|"+identity+"|"+prefixHash)
}

type resolvedCache struct {
	TTLSecs            int
	DeathSecs          int
	PreviousResponseID string
	PromptCacheKey     string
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
		}
	}
	c := conn.Scroll.Cache
	return resolvedCache{
		TTLSecs:            c.TTLSeconds,
		DeathSecs:          c.DeathSeconds,
		PreviousResponseID: normalizeHintMode(c.PreviousResponseID),
		PromptCacheKey:     normalizeHintMode(c.PromptCacheKey),
	}
}

func hintModeEnabled(mode string) bool {
	return !strings.EqualFold(strings.TrimSpace(mode), "off")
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
