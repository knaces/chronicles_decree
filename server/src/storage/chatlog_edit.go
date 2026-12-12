// Chat turn edits: metadata replacement, stale-prompt marking, and text
// replacement. A text edit clears the compression columns so the background
// compressor picks the row up again (chatlog_compressed.go owns that state).
package storage

import (
	"context"
	"fmt"
)

// SetChatTurnMeta replaces one turn's metadata blob.
func (m *Manager) SetChatTurnMeta(ctx context.Context, chatID, turnID int64, meta TurnMeta) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `UPDATE chatlog SET meta = ? WHERE id = ?`,
		EncodeTurnMeta(meta), turnID); err != nil {
		return fmt.Errorf("storage: set turn meta: %w", err)
	}
	return nil
}

// MarkPromptStaleFrom flags stored prompt metadata at or after a position.
// The transcript changed there, so every later prompt no longer describes
// the current context. Inclusive covers the edited turn itself.
func (m *Manager) MarkPromptStaleFrom(ctx context.Context, chatID int64, position float64, inclusive bool) error {
	op := ">"
	if inclusive {
		op = ">="
	}
	return m.markPromptStale(ctx, chatID,
		`SELECT id, meta FROM chatlog WHERE position `+op+` ?`, position)
}

// MarkAllPromptsStale flags every stored prompt in a chat. Used by reorder,
// where the affected context span is not a simple position suffix.
func (m *Manager) MarkAllPromptsStale(ctx context.Context, chatID int64) error {
	return m.markPromptStale(ctx, chatID, `SELECT id, meta FROM chatlog`, nil)
}

// markPromptStale rewrites rows whose meta carries prompt metadata.
func (m *Manager) markPromptStale(ctx context.Context, chatID int64, query string, args ...any) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: mark prompt stale begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("storage: mark prompt stale select: %w", err)
	}
	type update struct {
		id   int64
		meta string
	}
	var updates []update
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return fmt.Errorf("storage: mark prompt stale scan: %w", err)
		}
		meta := DecodeTurnMeta(raw)
		if meta.Prompt == nil || meta.Prompt.Stale {
			continue
		}
		meta.Prompt.Stale = true
		updates = append(updates, update{id: id, meta: EncodeTurnMeta(meta)})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fmt.Errorf("storage: mark prompt stale rows: %w", err)
	}
	_ = rows.Close()
	for _, u := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE chatlog SET meta = ? WHERE id = ?`, u.meta, u.id); err != nil {
			return fmt.Errorf("storage: mark prompt stale update %d: %w", u.id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: mark prompt stale commit: %w", err)
	}
	return nil
}

// SetChatTurnSummary replaces one turn's stored summary (the /db and
// /lastreply write target). Text is untouched, so compression state stays.
func (m *Manager) SetChatTurnSummary(ctx context.Context, chatID, turnID int64, summary string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `UPDATE chatlog SET summary = ? WHERE id = ?`, summary, turnID)
	if err != nil {
		return fmt.Errorf("storage: set chat turn summary %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}

// UpdateChatTurnContent replaces a committed reply in place: text, summary,
// and metadata in one write, keeping id and position. A text change clears the
// compression columns so the background compressor re-renders the row.
func (m *Manager) UpdateChatTurnContent(ctx context.Context, chatID, turnID int64, text, summary string, meta TurnMeta) (ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatTurn{}, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: update chat turn begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	res, err := tx.ExecContext(ctx,
		`UPDATE chatlog
		 SET compressed = CASE WHEN text = ? THEN compressed ELSE 0 END,
		     compressed_text = CASE WHEN text = ? THEN compressed_text ELSE NULL END,
		     text = ?, summary = ?, meta = ?
		 WHERE id = ?`,
		text, text, text, summary, EncodeTurnMeta(meta), turnID,
	)
	if err != nil {
		return ChatTurn{}, fmt.Errorf("storage: update chat turn %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ChatTurn{}, fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	turn, err := chatTurnByIDTx(ctx, tx, turnID)
	if err != nil {
		return ChatTurn{}, err
	}
	if err := tx.Commit(); err != nil {
		return ChatTurn{}, fmt.Errorf("storage: update chat turn commit: %w", err)
	}
	return turn, nil
}

// EditChatTurnText replaces a turn's text and clears the derived rendering
// state only when the text actually changed: compressed=0, compressed_text=NULL,
// and summary=NULL. The summary described the old text, so scroll must not
// prefer it over the edit. An unchanged save preserves both. The background
// compressor picks a cleared row up eventually; no active compression runs at
// prompt time.
func (m *Manager) EditChatTurnText(ctx context.Context, chatID, turnID int64, text string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE chatlog
		 SET compressed = CASE WHEN text = ? THEN compressed ELSE 0 END,
		     compressed_text = CASE WHEN text = ? THEN compressed_text ELSE NULL END,
		     summary = CASE WHEN text = ? THEN summary ELSE NULL END,
		     text = ?
		 WHERE id = ?`,
		text, text, text, text, turnID,
	)
	if err != nil {
		return fmt.Errorf("storage: edit chat turn %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	return nil
}
