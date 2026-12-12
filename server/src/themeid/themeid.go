// Package themeid owns the UI id grammar and the reserved segment set.
//
// A UI id names one built web UI (default, classic, react, ...) served by the
// static host; the same ids scope per-UI state. Route names and build/source
// directory names are reserved so they can never double as an id or a state
// scope. Static host and state store both call this package instead of
// carrying their own grammar. It imports no domain package.
package themeid

import (
	"regexp"
	"slices"
)

// MaxLen is the maximum UI id length in bytes.
const MaxLen = 32

// validID caps length at 32 in the pattern itself.
var validID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

// Valid reports whether id is a well-formed UI id. Reserved names are still
// well-formed; callers combine Valid with Reserved.
func Valid(id string) bool {
	return len(id) <= MaxLen && validID.MatchString(id)
}

// reservedSegments are route names and build/source directory names already
// owned elsewhere on the server. They cannot be UI ids.
var reservedSegments = map[string]struct{}{
	// Route names.
	"account":      {},
	"admin":        {},
	"apis":         {},
	"auth":         {},
	"capabilities": {},
	"characters":   {},
	"chats":        {},
	"client-info":  {},
	"connections":  {},
	"defaults":     {},
	"export":       {},
	"generation":   {},
	"guided":       {},
	"healthz":      {},
	"import":       {},
	"jobs":         {},
	"lorebook":     {},
	"lorebooks":    {},
	"profile":      {},
	"promptbook":   {},
	"providers":    {},
	"quickreplies": {},
	"search":       {},
	"secrets":      {},
	"shared":       {},
	"system":       {},
	"tokens":       {},
	"ui-state":     {},
	"ui-version":   {},
	"uis":          {},
	"universes":    {},
	"user":         {},
	"users":        {},

	// Build/source directory names.
	"app":          {},
	"app-react":    {},
	"classic-dev":  {},
	"coverage":     {},
	"node_modules": {},
	"scripts":      {},
	"src":          {},
}

// Reserved reports whether id collides with a route or build/source
// directory name.
func Reserved(id string) bool {
	_, ok := reservedSegments[id]
	return ok
}

// ReservedSegments returns the reserved names sorted for tests and docs
// guards.
func ReservedSegments() []string {
	out := make([]string, 0, len(reservedSegments))
	for id := range reservedSegments {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}
