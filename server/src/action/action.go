// Package action is the registered reply-block contract: one tag, one
// optional parser, and one optional handler. The reply pipeline extracts every
// registered block from the model output, strips it from the visible text, and
// dispatches the in-scope actions.
//
// The two built-in blocks (<state> chat notes and <db> command bodies) are
// actions; a new block (expressions, trackers, guided generation) registers
// here instead of growing another bespoke regex in the reply path.
package action

import (
	"context"
	"regexp"
	"strings"
)

// ReplyContext carries the generated message's owner/target for command
// macros and scoped writes. The user row is party id 0.
type ReplyContext struct {
	GroupID       string
	OwnerKind     string
	OwnerMember   int64
	TargetKind    string
	TargetMember  int64
	TargetMembers []int64
}

// Request describes the generation that produced a reply.
type Request struct {
	ChatID int64
	// Member is the party member id (0 = the user row, NULL internal rows keep
	// their own meaning); handlers decide whether it matters.
	Member int64
	// Main is true for the main scene reply. Party and universe reactions set
	// it false, so MainOnly actions never fire on them.
	Main bool
	// Context is the owner/target of this reply (command macros, scoped
	// writes).
	Context ReplyContext
}

// Action is one reply block.
type Action struct {
	// Tag is the block name as it appears in the reply (`state` matches
	// <state>...</state>, case-insensitively).
	Tag string
	// MainOnly limits the handler to main scene replies.
	MainOnly bool
	// Parse turns the block bodies (in reply order) into a handler payload.
	// nil means the bodies themselves are the payload. An error skips Apply.
	Parse func(bodies []string) (any, error)
	// Apply runs the side effect. nil makes the action strip-only, which is
	// how <db> works (its command bodies run after the draft exists).
	Apply func(ctx context.Context, req Request, payload any) error
}

// Result is one reply's extraction outcome.
type Result struct {
	// Visible is the reply text with every registered block removed.
	Visible string
	// Blocks holds the non-empty bodies per tag, in reply order. Only tags that
	// actually appeared are present.
	Blocks map[string][]string
	// Errors collects parse/handler failures. They never discard the reply.
	Errors []error
}

// InScope reports whether the action may run for this request.
func (a Action) InScope(req Request) bool {
	return !a.MainOnly || req.Main
}

// Pattern builds the canonical matcher for a tag: case-insensitive, across
// newlines, capturing the body. It is the one place block syntax is defined.
func Pattern(tag string) *regexp.Regexp {
	quoted := regexp.QuoteMeta(tag)
	return regexp.MustCompile(`(?is)<` + quoted + `>(.*?)</` + quoted + `>`)
}

// Extract strips one tag's blocks from text and returns the bodies (trimmed,
// empty ones dropped) plus the remaining text.
func Extract(text, tag string) ([]string, string) {
	re := Pattern(tag)
	matches := re.FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return nil, text
	}
	bodies := make([]string, 0, len(matches))
	for _, match := range matches {
		if body := strings.TrimSpace(match[1]); body != "" {
			bodies = append(bodies, body)
		}
	}
	return bodies, re.ReplaceAllString(text, "")
}

// Run extracts every action's block in slice order, strips them from the
// visible text, and dispatches the in-scope handlers. Unknown tags stay
// visible: only registered actions are stripped.
func Run(ctx context.Context, text string, actions []Action, req Request) Result {
	result := Result{Blocks: make(map[string][]string)}
	visible := text
	for _, action := range actions {
		bodies, rest := Extract(visible, action.Tag)
		visible = rest
		if len(bodies) == 0 {
			continue
		}
		result.Blocks[action.Tag] = bodies
		if action.Apply == nil || !action.InScope(req) {
			continue
		}
		var payload any = bodies
		if action.Parse != nil {
			parsed, err := action.Parse(bodies)
			if err != nil {
				result.Errors = append(result.Errors, err)
				continue
			}
			payload = parsed
		}
		if err := action.Apply(ctx, req, payload); err != nil {
			result.Errors = append(result.Errors, err)
		}
	}
	result.Visible = strings.TrimSpace(visible)
	return result
}
