package expression

import (
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/pictures"
)

// ExecuteScene handles /scene: it shows a picture of the place behind the chat,
// and has one made when there is none. It looks for a picture being made before
// it looks for finished ones, so one that finishes meanwhile is not made twice.
func (m *Manager) ExecuteScene(ctx context.Context, cmd commands.SceneCommand, inv commands.Invocation) (commands.Result, error) {
	chatID := inv.Meta.ChatID
	row, err := m.reply(ctx, chatID, cmd.RowID)
	if err != nil {
		return commands.Result{}, err
	}
	byHand := inv.Meta.Context == commands.ContextComposer
	making := ""
	if len(cmd.Tags) > 0 && !cmd.New {
		if making, err = m.deps.SceneInTheMaking(ctx, chatID, cmd.Tags[0]); err != nil {
			return commands.Result{}, err
		}
		galleries, err := m.deps.Galleries(ctx, chatID)
		if err != nil {
			return commands.Result{}, err
		}
		if views, total := pictures.FindPlace(galleries, strings.Join(cmd.Tags, ", ")); len(views) > 0 {
			view, arrived, err := m.chooseView(ctx, chatID, galleries, views, cmd.Tags[0])
			if err != nil {
				return commands.Result{}, err
			}
			next := chat.Background{Picture: view.Ref}
			if err := m.deps.Chat.SetRowBackground(ctx, chatID, row.ID, &next); err != nil {
				return commands.Result{}, err
			}
			if arrived && !byHand {
				// The one chosen shows until another view is there.
				if _, err := m.deps.MakeScene(ctx, images.SceneRequest{ChatID: chatID, RowID: row.ID, Tags: cmd.Tags, Have: total, Making: making}); err != nil {
					return commands.Result{}, err
				}
			}
			return commands.Result{
				Kind: commands.ResultRowChange, Message: "background set",
				Data: map[string]any{"row_id": row.ID, "background": next},
			}, nil
		}
	}
	return m.deps.MakeScene(ctx, images.SceneRequest{
		ChatID: chatID, RowID: row.ID, Tags: cmd.Tags, Making: making, ByHand: byHand,
	})
}

// chooseView picks one of the pictures that fit a place equally well, and
// reports whether the story just came there. A chat with one picture per place
// takes the newest; with more they take turns, and the one that shows stays
// while the story does.
func (m *Manager) chooseView(ctx context.Context, chatID string, galleries []pictures.Gallery, views []pictures.View, place string) (pictures.View, bool, error) {
	perPlace, err := m.deps.ViewsPerPlace(ctx, chatID)
	if err != nil || perPlace == 1 {
		return views[0], false, err
	}
	rows, err := m.deps.Chat.AllRows(ctx, chatID)
	if err != nil {
		return pictures.View{}, false, err
	}
	now, err := m.Background(ctx, chatID)
	if err != nil {
		return pictures.View{}, false, err
	}
	arrived := true
	if now != nil {
		for _, view := range views {
			if view.Picture == now.Picture {
				return view, false, nil
			}
		}
		// Another picture of the same place, such as the one by day.
		all, _ := pictures.FindPlace(galleries, place)
		arrived = !slices.ContainsFunc(all, func(v pictures.View) bool { return v.Picture == now.Picture })
	}
	last := map[pictures.Picture]int{}
	for i, row := range rows {
		if row.Meta.Background != nil {
			if found, _, ok := pictures.FindRef(galleries, "", row.Meta.Background.Picture); ok {
				last[found] = i + 1
			}
		}
	}
	return slices.MinFunc(views, func(a, b pictures.View) int { return last[a.Picture] - last[b.Picture] }), arrived, nil
}
