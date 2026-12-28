package chat

import (
	"context"
	"slices"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Reply returns one written reply; an empty rowID is the newest one.
func (m *Manager) Reply(ctx context.Context, chatID, rowID string) (Row, error) {
	rows, err := m.AllRows(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	for _, row := range slices.Backward(rows) {
		if row.Role == "assistant" && row.Origin != "greeting" && (rowID == "" || row.ID == rowID) {
			return row, nil
		}
	}
	if rowID == "" {
		return Row{}, apperr.NotFound("there is no reply yet")
	}
	return Row{}, apperr.NotFound("reply not found")
}

// MayChangeTexts refuses a command that writes over what the AI said or will
// remember of it, when a card or the model gave it and the chat does not allow
// that. What the user typed, and the user's own rules, need no permission.
func (m *Manager) MayChangeTexts(ctx context.Context, chatID string, meta commands.RequestMeta) error {
	if meta.ByUser() {
		return nil
	}
	settings, err := m.GetSettings(ctx, chatID)
	if err != nil {
		return err
	}
	if allowed, _ := settings.Values[SettingActionsTexts].(bool); allowed {
		return nil
	}
	return apperr.Forbidden("the card or the AI asked to reword or shorten a message; allow it in this chat's settings, or switch the card's rule off")
}

// AddRewording adds text to a reply as another selected variant, when the reply
// still reads source and stands in the last turn. It tells the same events, so
// what belongs to the reply goes with it: marks, stored values, and what older
// history sends in its place.
func (m *Manager) AddRewording(ctx context.Context, chatID, rowID, source, text string) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	if text == source {
		return nil
	}
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		if current.Text != source {
			return apperr.Conflict("the reply was changed meanwhile", nil)
		}
		if err := m.requireLastTurnTx(ctx, tx, current); err != nil {
			return apperr.Conflict("the story went on meanwhile", nil)
		}
		prior := current.Variants
		if len(prior) == 0 {
			prior = []string{current.Text}
		}
		variants, selected := appendVariant(prior, text)
		now := m.nowMs()
		if err := m.writeRowTextTx(ctx, tx, current, text, variants, selected, now, true); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE chat_row SET summary = ? WHERE id = ?`, current.Summary, rowID); err != nil {
			return err
		}
		if current.CompressedText == "" || len(current.CompressedText) >= len(text) {
			return nil
		}
		return compress.SetTx(ctx, tx, rowID, current.CompressedText, current.CompressedModel, now)
	})
	if err != nil {
		return err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: rowID, RefID: rowID})
	return nil
}

// compressedByHand is the compressed_model of a text no engine wrote.
const compressedByHand = "command"

// SetCompressed stores the short text of a message, in place of the one it has;
// "" clears it.
func (m *Manager) SetCompressed(ctx context.Context, chatID, rowID, text string) error {
	if text == "" {
		_, err := m.ClearCompressed(ctx, chatID, rowID)
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		row, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		if len(text) >= len(row.Text) {
			return apperr.Validation("the compressed text must be shorter than the message", "text")
		}
		return compress.SetTx(ctx, tx, rowID, text, compressedByHand, m.nowMs())
	})
	if err != nil {
		return err
	}
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeCompression, OldestTouched: rowID, RefID: rowID})
	return nil
}
