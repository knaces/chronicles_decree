// Chat turn compression state: the background compressor is the only writer
// of compressed_text, and scroll only reads it at rebuild. Mutations clear
// the columns (see EditChatTurnText), which is the compressor's work queue.
package storage

import (
	"context"
	"fmt"
)

// SetCompressedText stores the background compressor's output for one
// turn (compressed=1 + compressed_text). Unknown turn -> ErrNotFound.
// The compressor is the only writer of this column; scroll reads it at
// the next rebuild. Mutations clear it (see EditChatTurnText).
func (m *Manager) SetCompressedText(ctx context.Context, chatID, turnID int64, text string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE chatlog SET compressed = 1, compressed_text = ? WHERE id = ?`,
		text, turnID,
	)
	if err != nil {
		return fmt.Errorf("storage: set compressed text %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}

// ClearCompressedText resets one turn to raw (compressor reset / debug).
func (m *Manager) ClearCompressedText(ctx context.Context, chatID, turnID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE chatlog SET compressed = 0, compressed_text = NULL WHERE id = ?`, turnID,
	)
	if err != nil {
		return fmt.Errorf("storage: clear compressed text %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}
