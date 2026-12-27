package expression

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/pictures"
)

// ExecuteScene handles /scene: it shows a picture of the place behind the chat,
// and has one made when there is none. Looking and making are one step, so two
// rules cannot make the same place twice.
func (m *Manager) ExecuteScene(ctx context.Context, cmd commands.SceneCommand, inv commands.Invocation) (commands.Result, error) {
	chatID := inv.Meta.ChatID
	row, err := m.reply(ctx, chatID, cmd.RowID)
	if err != nil {
		return commands.Result{}, err
	}
	if len(cmd.Tags) > 0 && !cmd.New {
		galleries, err := m.deps.Galleries(ctx, chatID)
		if err != nil {
			return commands.Result{}, err
		}
		if _, ref, ok := pictures.FindPlace(galleries, strings.Join(cmd.Tags, ", ")); ok {
			next := chat.Background{Picture: ref}
			if err := m.deps.Chat.SetRowBackground(ctx, chatID, row.ID, &next); err != nil {
				return commands.Result{}, err
			}
			return commands.Result{
				Kind: commands.ResultRowChange, Message: "background set",
				Data: map[string]any{"row_id": row.ID, "background": next},
			}, nil
		}
	}
	return m.deps.MakeScene(ctx, images.SceneRequest{
		ChatID: chatID, RowID: row.ID, Tags: cmd.Tags, New: cmd.New, ByHand: inv.Meta.Context == commands.ContextComposer,
	})
}
