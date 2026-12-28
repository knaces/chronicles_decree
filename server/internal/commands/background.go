package commands

import (
	"context"
	"slices"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// BackgroundCommand is one parsed /background command. RowID is empty for the
// newest reply. Picture is a picture's id or tags; "none" clears, and an empty
// one keeps the picture that is there.
type BackgroundCommand struct {
	RowID   string
	Picture string
	// Pick is "random" or a position counted from 0; empty is the first.
	Pick string
	// Opacity in percent and Fit are what the command names; 0 and "" leave them
	// to the user.
	Opacity int
	Fit     string
}

// BackgroundFits are the ways a background fills the chat, the default first.
var BackgroundFits = []string{"fill", "fit", "stretch"}

const usageBackground = "/background [turn=<id>] <picture id or tags> [pick=random|<n>] [opacity=<1-100>] [fit=fill|fit|stretch] | none"

func (r *Registry) handleBackground(ctx context.Context, inv Invocation) (Result, error) {
	r.mu.RLock()
	executor := r.expressions
	r.mu.RUnlock()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/background is not available")
	}
	rowID, text, err := ReplyTarget(inv)
	if err != nil {
		return Result{}, err
	}
	cmd, err := parseBackground(text)
	if err != nil {
		return Result{}, err
	}
	cmd.RowID = rowID
	if cmd.Picture == "null" || cmd.Picture == "" && (inv.Meta.Context != ContextComposer || cmd.Opacity == 0 && cmd.Fit == "") {
		if inv.Meta.Context == ContextComposer {
			return Result{}, apperr.Validation("invalid /background command", "usage: "+usageBackground)
		}
		// The search in a rule found nothing: the background stays as it is.
		return Result{Kind: ResultToast, Message: "no background given"}, nil
	}
	return executor.ExecuteBackground(ctx, cmd, inv)
}

func parseBackground(text string) (BackgroundCommand, error) {
	var cmd BackgroundCommand
	var words []string
	for _, word := range strings.Fields(text) {
		key, value, found := strings.Cut(strings.TrimSuffix(word, ","), "=")
		ok := true
		switch strings.ToLower(key) {
		case "opacity":
			n, err := strconv.Atoi(strings.TrimSuffix(value, "%"))
			cmd.Opacity, ok = n, err == nil && n >= 1 && n <= 100
		case "fit":
			cmd.Fit = strings.ToLower(value)
			ok = slices.Contains(BackgroundFits, cmd.Fit)
		case "pick":
			cmd.Pick = strings.ToLower(value)
			n, err := strconv.Atoi(cmd.Pick)
			ok = cmd.Pick == "random" || err == nil && n >= 0
		default:
			found = false
		}
		if !found {
			words = append(words, word)
		} else if !ok {
			return cmd, apperr.Validation("invalid /background command", "usage: "+usageBackground)
		}
	}
	name, err := NormalizeCommandText(strings.Join(words, " "))
	cmd.Picture = strings.Trim(name, ", ")
	return cmd, err
}
