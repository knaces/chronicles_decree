// Package refs normalizes name-reference lists. Chat settings, promptbook
// resolution, character seeding, the Scroll, and lorebook attachments all
// store "a list of names" with the same rule: trim, drop empty, keep the
// first occurrence, preserve order.
package refs

import "strings"

// Normalize trims names, drops empties, and removes exact duplicates,
// preserving the first occurrence's order.
func Normalize(names []string) []string {
	return normalize(names, false)
}

// NormalizeFold is Normalize with case-insensitive duplicate detection
// (lorebook attachment names are case-insensitive by contract).
func NormalizeFold(names []string) []string {
	return normalize(names, true)
}

// Merge concatenates groups and normalizes the result (profile refs before
// chat-scoped refs, first-wins).
func Merge(groups ...[]string) []string {
	total := 0
	for _, group := range groups {
		total += len(group)
	}
	joined := make([]string, 0, total)
	for _, group := range groups {
		joined = append(joined, group...)
	}
	return Normalize(joined)
}

func normalize(names []string, fold bool) []string {
	out := make([]string, 0, len(names))
	seen := make(map[string]bool, len(names))
	for _, raw := range names {
		name := strings.TrimSpace(raw)
		key := name
		if fold {
			key = strings.ToLower(name)
		}
		if name == "" || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, name)
	}
	return out
}
