// Package library holds the shared import/naming contract for shareable
// entities: the import mode, the decision for a name collision, unique-name
// allocation, action tallies, strict JSON decoding, and id generation.
// It deliberately imports no entity manager package.
package library

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strings"

	"chronicles-decree/server/internal/apperr"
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
		return "", apperr.Validation("invalid import mode", fmt.Sprintf("mode %q must be skip, overwrite, or copy", raw))
	}
}

// Action is what an import did.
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

// Resolve decides what to do with one incoming item:
//
//	not exists                -> added
//	identical content         -> duplicate (never copied)
//	mode skip                 -> skipped, or updated when the existing one is
//	                             known to be as it was brought in (untouched)
//	mode copy                 -> renamed (copyCandidate allocates the name)
//	mode overwrite            -> overwritten
func Resolve(exists, same, untouched bool, mode Mode, copyCandidate func() (string, error)) (Decision, error) {
	if !exists {
		return Decision{Action: ActionAdded}, nil
	}
	if same {
		return Decision{Action: ActionDuplicate}, nil
	}
	switch mode {
	case ModeSkip:
		if untouched {
			return Decision{Action: ActionUpdated}, nil
		}
		return Decision{Action: ActionSkipped}, nil
	case ModeOverwrite:
		return Decision{Action: ActionOverwritten}, nil
	case ModeCopy:
		if copyCandidate == nil {
			return Decision{}, apperr.Conflict("copy mode has no allocator", nil)
		}
		name, err := copyCandidate()
		if err != nil {
			return Decision{}, err
		}
		return Decision{Action: ActionRenamed, Name: name}, nil
	default:
		return Decision{}, apperr.Conflict(fmt.Sprintf("unknown import mode %q", mode), nil)
	}
}

// Unique returns the first free "base (n)" name (n starts at 2).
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

// Tally counts import actions for JSON responses.
type Tally struct {
	Added       int `json:"added"`
	Updated     int `json:"updated"`
	Overwritten int `json:"overwritten"`
	Renamed     int `json:"renamed"`
	Skipped     int `json:"skipped"`
	Duplicate   int `json:"duplicate"`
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

// DecodeStrictJSON decodes one JSON object into dst, rejecting unknown fields,
// trailing data, and non-object roots with apperr.Validation.
func DecodeStrictJSON(raw []byte, dst any) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return apperr.Validation("invalid JSON", "empty document")
	}
	if trimmed[0] != '{' {
		return apperr.Validation("invalid JSON", "value must be a JSON object")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return apperr.Validation("invalid JSON", err.Error())
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return apperr.Validation("invalid JSON", "unexpected trailing data")
	}
	return nil
}

// DecodeStrictJSONValue decodes one JSON value (any type) from raw while
// preserving numbers as json.Number. Empty input, malformed JSON, and trailing
// data are rejected with apperr.Validation.
func DecodeStrictJSONValue(raw []byte) (any, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, apperr.Validation("invalid JSON", "value is required")
	}
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	var value any
	if err := dec.Decode(&value); err != nil {
		return nil, apperr.Validation("invalid JSON", err.Error())
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		if err == nil {
			return nil, apperr.Validation("invalid JSON", "unexpected trailing data")
		}
		return nil, apperr.Validation("invalid JSON", err.Error())
	}
	return value, nil
}

// ErrorText formats an error including apperr detail and cause so wrapped
// messages keep the offending field/key.
func ErrorText(err error) string {
	if err == nil {
		return ""
	}
	if ae, ok := apperr.From(err); ok {
		msg := ae.Message
		if detail, ok := ae.Details["detail"].(string); ok && detail != "" {
			msg += ": " + detail
		}
		if ae.Cause != nil {
			msg += ": " + ae.Cause.Error()
		}
		if ae.Code != "" {
			return string(ae.Code) + ": " + msg
		}
		return msg
	}
	return err.Error()
}

// NewID returns a random opaque id (32 hex chars).
func NewID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("library: random id generation failed: " + err.Error())
	}
	return hex.EncodeToString(b[:])
}

// Slug turns a name into a filesystem-safe token.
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

// ShareName is the deterministic shared filename for one exported entity:
// <kind>_<name slug><ext>.
func ShareName(kind, name, ext string) string {
	slug := Slug(name, kind)
	if len(slug) > 80 {
		slug = slug[:80]
	}
	return kind + "_" + slug + ext
}

// CleanTags returns a non-nil copy of tags with surrounding whitespace trimmed.
func CleanTags(tags []string) []string {
	out := make([]string, 0, len(tags))
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag != "" {
			out = append(out, tag)
		}
	}
	return out
}
