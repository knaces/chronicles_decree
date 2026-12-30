package commands

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// MusicCommand is one parsed /music command. RowID is empty for the newest
// reply. Play is a mood, or the id or tags of a track; "none" is silence.
type MusicCommand struct {
	RowID string
	Play  string
}

// MusicExecutor changes what a chat plays.
type MusicExecutor interface {
	ExecuteMusic(ctx context.Context, cmd MusicCommand, inv Invocation) (Result, error)
}

const usageMusic = "/music [turn=<id>] <mood>|<track id or tags>|none"

// SetMusicExecutor wires /music.
func (r *Registry) SetMusicExecutor(executor MusicExecutor) {
	r.mu.Lock()
	r.music = executor
	r.mu.Unlock()
}

func (r *Registry) handleMusic(ctx context.Context, inv Invocation) (Result, error) {
	r.mu.RLock()
	executor := r.music
	r.mu.RUnlock()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/music is not available")
	}
	rowID, text, err := ReplyTarget(inv)
	if err != nil {
		return Result{}, err
	}
	if text, err = NormalizeCommandText(text); err != nil {
		return Result{}, err
	}
	text = strings.Trim(text, " .,!?:;\"'*[]()")
	if text == "" || text == "null" {
		if inv.Meta.Context == ContextComposer {
			return Result{}, apperr.Validation("invalid /music command", "usage: "+usageMusic)
		}
		// The rule caught no mood: the music stays as it is.
		return Result{Kind: ResultToast, Message: "no mood given"}, nil
	}
	return executor.ExecuteMusic(ctx, MusicCommand{RowID: rowID, Play: text}, inv)
}
