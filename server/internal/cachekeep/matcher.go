package cachekeep

import (
	"slices"
	"strings"
)

// Descriptor is the normalized connection affinity input for profile
// matching: protocol, base-URL host with optional path, model slug, and
// provider routing facts (allow/order). Callers normalize before building
// the descriptor; matching itself lowercases defensively.
type Descriptor struct {
	Protocol         string   `json:"protocol,omitempty"`
	Endpoint         string   `json:"endpoint,omitempty"`
	Model            string   `json:"model,omitempty"`
	RoutingProviders []string `json:"routing_providers,omitempty"`
	BreakpointTTL    string   `json:"breakpoint_ttl,omitempty"`
}

// matches reports whether one matcher accepts the descriptor. An absent
// matcher accepts everything (fallback profile semantics).
func (m *Matcher) matches(d Descriptor) bool {
	if m == nil {
		return true
	}
	if !matchAny(m.Protocols, d.Protocol) {
		return false
	}
	if !matchAny(m.HostPatterns, d.Endpoint) {
		return false
	}
	if !matchAny(m.ModelPatterns, d.Model) {
		return false
	}
	if len(m.BreakpointTTLs) > 0 && !slices.Contains(m.BreakpointTTLs, d.BreakpointTTL) {
		return false
	}
	if !matchRouting(m.RoutingProviders, d.RoutingProviders) {
		return false
	}
	return true
}

func matchAny(patterns []string, value string) bool {
	if len(patterns) == 0 {
		return true
	}
	for _, pattern := range patterns {
		if matchGlob(pattern, value) {
			return true
		}
	}
	return false
}

func matchRouting(patterns, providers []string) bool {
	if len(patterns) == 0 {
		return true
	}
	for _, provider := range providers {
		for _, pattern := range patterns {
			if matchGlob(pattern, provider) {
				return true
			}
		}
	}
	return false
}

// matchGlob reports whether the case-insensitive glob pattern matches s:
// `*` matches any sequence (including `/`), `?` one byte, others literal.
// path.Match is not reused because its `*` never crosses `/`, and model
// slugs and URL host/path values contain slashes.
func matchGlob(pattern, s string) bool {
	return globMatch(strings.ToLower(pattern), strings.ToLower(s))
}

func globMatch(pattern, s string) bool {
	for len(pattern) > 0 {
		switch pattern[0] {
		case '*':
			for len(pattern) > 0 && pattern[0] == '*' {
				pattern = pattern[1:]
			}
			if len(pattern) == 0 {
				return true
			}
			for i := 0; i <= len(s); i++ {
				if globMatch(pattern, s[i:]) {
					return true
				}
			}
			return false
		case '?':
			if len(s) == 0 {
				return false
			}
			pattern, s = pattern[1:], s[1:]
		default:
			if len(s) == 0 || pattern[0] != s[0] {
				return false
			}
			pattern, s = pattern[1:], s[1:]
		}
	}
	return len(s) == 0
}
