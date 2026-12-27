package expression

import (
	"context"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/pictures"
)

// ShownBackground is the background of the last reply that names one.
type ShownBackground struct {
	RowID   string `json:"row_id"`
	Name    string `json:"name"`
	Opacity int    `json:"opacity,omitempty"`
	Fit     string `json:"fit,omitempty"`
	pictures.Picture
}

// Background is what the chat shows behind its messages, or nil. A picture that
// is still being made, or is gone, leaves the one before it.
func (m *Manager) Background(ctx context.Context, chatID string) (*ShownBackground, error) {
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return nil, err
	}
	var galleries []pictures.Gallery
	for _, row := range slices.Backward(rows) {
		shown := row.Meta.Background
		if shown == nil {
			continue
		}
		if galleries == nil {
			if galleries, err = m.deps.Galleries(ctx, chatID); err != nil {
				return nil, err
			}
		}
		for _, picture := range append([]string{shown.Picture}, shown.Before...) {
			if picture == "" {
				return nil, nil
			}
			if found, name, ok := pictures.FindRef(galleries, "", picture); ok {
				return &ShownBackground{RowID: row.ID, Name: name, Opacity: shown.Opacity, Fit: shown.Fit, Picture: found}, nil
			}
		}
	}
	return nil, nil
}

// ExecuteBackground handles /background. The reply keeps it, so it goes back
// with a swipe or a deleted turn.
func (m *Manager) ExecuteBackground(ctx context.Context, cmd commands.BackgroundCommand, inv commands.Invocation) (commands.Result, error) {
	chatID := inv.Meta.ChatID
	row, err := m.reply(ctx, chatID, cmd.RowID)
	if err != nil {
		return commands.Result{}, err
	}
	next := chat.Background{Opacity: cmd.Opacity, Fit: cmd.Fit}
	switch {
	case cmd.Picture == "":
		now, err := m.Background(ctx, chatID)
		if err != nil {
			return commands.Result{}, err
		}
		if now == nil {
			return commands.Result{}, apperr.Validation("the chat has no background", "name a picture by its id or tags")
		}
		if next.Picture = now.Name; next.Opacity == 0 {
			next.Opacity = now.Opacity
		}
		if next.Fit == "" {
			next.Fit = now.Fit
		}
	case !strings.EqualFold(cmd.Picture, "none"):
		galleries, err := m.deps.Galleries(ctx, chatID)
		if err != nil {
			return commands.Result{}, err
		}
		if next.Picture = pick(galleries, cmd.Picture, cmd.Pick); next.Picture == "" {
			return commands.Result{}, apperr.Validation("no picture found", "no picture has this id or these tags: "+cmd.Picture)
		}
	default:
		next = chat.Background{}
	}
	if err := m.deps.Chat.SetRowBackground(ctx, chatID, row.ID, &next); err != nil {
		return commands.Result{}, err
	}
	return commands.Result{
		Kind: commands.ResultRowChange, Message: "background set",
		Data: map[string]any{"row_id": row.ID, "background": next},
	}, nil
}

// pick returns the text to store for one of the pictures that fit, or "".
func pick(galleries []pictures.Gallery, search, which string) string {
	fits := pictures.Search(galleries, search)
	if len(fits) == 0 {
		return ""
	}
	at, _ := strconv.Atoi(which)
	if which == "random" {
		at = rand.IntN(len(fits))
	}
	if at >= len(fits) {
		return ""
	}
	return fits[at]
}
