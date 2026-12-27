package commands

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// SceneCommand is one parsed /scene command. RowID is empty for the newest
// reply; Place is empty for wherever the story is now.
type SceneCommand struct {
	RowID string
	// Tags are the place, then what else is known of it.
	Tags []string
	// New makes a picture even when there is one of the place.
	New bool
}

const usageScene = "/scene [turn=<id>] [<place>[, <time or weather>]] [new]"

func (r *Registry) handleScene(ctx context.Context, inv Invocation) (Result, error) {
	r.mu.RLock()
	executor := r.expressions
	r.mu.RUnlock()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/scene is not available")
	}
	rowID, text, err := replyTarget(inv)
	if err != nil {
		return Result{}, err
	}
	if text, err = NormalizeCommandText(text); err != nil {
		return Result{}, err
	}
	cmd := parseScene(text)
	cmd.RowID = rowID
	if len(cmd.Tags) == 0 && inv.Meta.Context != ContextComposer {
		// The rule caught no place: the background stays as it is.
		return Result{Kind: ResultToast, Message: "no place given"}, nil
	}
	return executor.ExecuteScene(ctx, cmd, inv)
}

func parseScene(text string) SceneCommand {
	var cmd SceneCommand
	words := strings.Fields(text)
	if last := len(words) - 1; last >= 0 && strings.EqualFold(words[last], "new") {
		cmd.New, words = true, words[:last]
	}
	for tag := range strings.SplitSeq(strings.Join(words, " "), ",") {
		if tag = strings.Trim(tag, " .!?:;\"'*[]()"); tag != "" && tag != "null" {
			cmd.Tags = append(cmd.Tags, tag)
		}
	}
	return cmd
}
