// Package library holds the shared import/naming contract for shareable
// entities (universes, characters, promptbooks, lorebooks): the import mode,
// the decision for a name collision, unique-name allocation, and action
// tallies.
//
// It deliberately imports no manager package; callers supply existence and
// name-allocation callbacks.
package library

import (
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
)

// Mode is how an import resolves an existing name.
type Mode string

const (
	ModeSkip      Mode = "skip"
	ModeOverwrite Mode = "overwrite"
	ModeCopy      Mode = "copy"
)

// ParseMode normalizes the query/argument mode (empty means skip).
func ParseMode(raw string) (Mode, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", string(ModeSkip):
		return ModeSkip, nil
	case string(ModeOverwrite):
		return ModeOverwrite, nil
	case string(ModeCopy):
		return ModeCopy, nil
	default:
		return "", fmt.Errorf("%w: mode must be skip, overwrite, or copy", apperr.ErrValidation)
	}
}

// Action is what an import did. The values are API surface (bundle tallies).
type Action string

const (
	ActionAdded       Action = "added"
	ActionUpdated     Action = "updated"
	ActionOverwritten Action = "overwritten"
	ActionRenamed     Action = "renamed"
	ActionSkipped     Action = "skipped"
	ActionDuplicate   Action = "duplicate"
)

// Decision is the outcome of resolving one import against an existing name.
type Decision struct {
	Action Action
	// Name is the allocated name for ActionRenamed.
	Name string
}

// Resolve decides what to do with one incoming item.
//
//	not exists                -> added
//	identical content         -> duplicate (never copied)
//	same creator, newer       -> updated (even in skip mode)
//	mode skip                 -> skipped
//	mode copy                 -> renamed (copyCandidate allocates the name)
//	mode overwrite            -> overwritten
//
// copyCandidate runs only for mode copy and must return a free name.
func Resolve(exists, same, upgrade bool, mode Mode, copyCandidate func() (string, error)) (Decision, error) {
	if !exists {
		return Decision{Action: ActionAdded}, nil
	}
	if same {
		return Decision{Action: ActionDuplicate}, nil
	}
	if upgrade {
		return Decision{Action: ActionUpdated}, nil
	}
	switch mode {
	case ModeSkip:
		return Decision{Action: ActionSkipped}, nil
	case ModeOverwrite:
		return Decision{Action: ActionOverwritten}, nil
	case ModeCopy:
		if copyCandidate == nil {
			return Decision{}, fmt.Errorf("%w: copy mode has no allocator", apperr.ErrConflict)
		}
		name, err := copyCandidate()
		if err != nil {
			return Decision{}, err
		}
		return Decision{Action: ActionRenamed, Name: name}, nil
	default:
		return Decision{}, fmt.Errorf("%w: unknown import mode %q", apperr.ErrConflict, mode)
	}
}

// Unique returns the first free "base (n)" name (n starts at 2). Numeric
// suffixes are for promptbooks and lorebooks; universes and characters use
// the identity allocator instead.
func Unique(base string, exists func(string) bool) string {
	base = strings.TrimSpace(base)
	for i := 2; i < 1000; i++ {
		candidate := fmt.Sprintf("%s (%d)", base, i)
		if !exists(candidate) {
			return candidate
		}
	}
	return base + " (copy)"
}

// Tally counts import actions for the JSON/archive responses.
type Tally struct {
	Added       int
	Updated     int
	Overwritten int
	Renamed     int
	Skipped     int
	Duplicate   int
}

// Add counts one action; unknown actions are ignored.
func (t *Tally) Add(action Action) {
	switch action {
	case ActionAdded:
		t.Added++
	case ActionUpdated:
		t.Updated++
	case ActionOverwritten:
		t.Overwritten++
	case ActionRenamed:
		t.Renamed++
	case ActionSkipped:
		t.Skipped++
	case ActionDuplicate:
		t.Duplicate++
	}
}

// Imported is the total number of stored or updated items.
func (t Tally) Imported() int {
	return t.Added + t.Updated + t.Overwritten + t.Renamed
}

// Slug turns a display name into a filesystem-safe token (used for the
// reserved character asset directory).
func Slug(name, fallback string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '-', r == '_':
			b.WriteRune(r)
		case r == ' ':
			b.WriteRune('-')
		default:
			b.WriteRune('_')
		}
	}
	out := strings.Trim(b.String(), "-_")
	if out == "" {
		return fallback
	}
	return out
}
