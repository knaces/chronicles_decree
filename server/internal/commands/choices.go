package commands

import (
	"context"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// ChoicesExecutor stores the answers a reply offers the user and returns the
// row and the choices it kept. An empty rowID is the newest reply.
type ChoicesExecutor func(ctx context.Context, chatID, rowID string, choices []string) (string, []string, error)

// listMarker is what models put before a list item.
var listMarker = regexp.MustCompile(`^(?:[-*•]|\(?(?:\d{1,2}[.):]|[A-Ha-h][.)]))\s+`)

// ParseChoices reads one choice per line, or a single line divided by "|".
// List markers and bold marks are not part of a choice.
func ParseChoices(text string) []string {
	separator := "\n"
	if text = strings.TrimSpace(text); !strings.Contains(text, separator) {
		separator = "|"
	}
	var out []string
	for line := range strings.SplitSeq(text, separator) {
		line = listMarker.ReplaceAllString(strings.TrimSpace(line), "")
		if line = strings.TrimSpace(strings.ReplaceAll(line, "**", "")); line != "" {
			out = append(out, line)
		}
	}
	return out
}

// handleChoices parses "[turn=<id>] <choices>|none". A command from a reply
// without a target sets that reply, and fails when it committed no row.
func (r *Registry) handleChoices(ctx context.Context, inv Invocation) (Result, error) {
	r.mu.RLock()
	store := r.choices
	r.mu.RUnlock()
	if store == nil {
		return Result{}, apperr.NotConfigured("/choices is not available")
	}
	rowID, text, err := ReplyTarget(inv)
	if err != nil {
		return Result{}, err
	}
	var choices []string
	if !strings.EqualFold(text, "none") {
		if choices = ParseChoices(text); len(choices) == 0 {
			return Result{}, apperr.Validation("invalid /choices command", "usage: "+usageChoices)
		}
	}
	id, kept, err := store(ctx, inv.Meta.ChatID, rowID, choices)
	if err != nil {
		return Result{}, err
	}
	return Result{Kind: ResultRowChange, Message: "choices set", Data: map[string]any{"row_id": id, "choices": kept}}, nil
}

const usageChoices = "/choices [turn=<id>] <choice> | <choice> ... (or one per line) | none"

// ReplyTarget splits "[turn=<id>] <text>" of a command about a reply. Outside
// the composer a command without a target is about the reply it came from.
func ReplyTarget(inv Invocation) (rowID, text string, err error) {
	text = strings.TrimSpace(inv.ArgText)
	if first, rest := splitToken(text); strings.HasPrefix(first, "turn=") && first != "turn=" {
		rowID, text = strings.TrimPrefix(first, "turn="), strings.TrimSpace(rest)
	}
	if rowID == "" && inv.Meta.Context != ContextComposer {
		if rowID = inv.Meta.Reply.RowID; rowID == "" {
			return "", "", apperr.Validation("invalid /"+inv.Name+" command", "this reply committed no row")
		}
	}
	return rowID, text, nil
}

// SetChoicesExecutor wires /choices.
func (r *Registry) SetChoicesExecutor(executor ChoicesExecutor) {
	r.mu.Lock()
	r.choices = executor
	r.mu.Unlock()
}
