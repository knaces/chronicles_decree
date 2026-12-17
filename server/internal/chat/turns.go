package chat

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// ChatState is the state snapshot for one chat: registry chat, settings, and
// newest rows ascending (position, id) with HasMoreRows when older rows exist.
type ChatState struct {
	Chat        Chat
	Settings    Settings
	Rows        []Row
	HasMoreRows bool
}

// RowPage is one ascending page of rows plus HasMore when older rows exist
// beyond the page.
type RowPage struct {
	Rows    []Row
	HasMore bool
}

func clampLimit(limit, def, max int) int {
	if limit <= 0 {
		return def
	}
	if limit > max {
		return max
	}
	return limit
}

// pageRowsTx loads the newest limit rows (optionally strictly older than
// beforePosition) ascending by (position, id) and derives Parent/TurnOrdinal
// using boundary context from rows before the page.
func (m *Manager) pageRowsTx(ctx context.Context, tx storage.Tx, beforePosition *int64, limit int) ([]Row, bool, error) {
	var (
		rows storage.Rows
		err  error
	)
	if beforePosition == nil {
		rows, err = tx.Query(ctx, rowColumns+` ORDER BY position DESC, id DESC LIMIT ?`, limit+1)
	} else {
		rows, err = tx.Query(ctx, rowColumns+` WHERE position < ? ORDER BY position DESC, id DESC LIMIT ?`, *beforePosition, limit+1)
	}
	if err != nil {
		return nil, false, err
	}
	var desc []Row
	for rows.Next() {
		r, err := scanRow(rows)
		if err != nil {
			_ = rows.Close()
			return nil, false, err
		}
		desc = append(desc, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, false, err
	}
	if err := rows.Close(); err != nil {
		return nil, false, err
	}
	hasMore := len(desc) > limit
	if hasMore {
		desc = desc[:limit]
	}
	page := make([]Row, len(desc))
	for i := range desc {
		page[len(desc)-1-i] = desc[i]
	}
	if len(page) > 0 {
		if err := m.derivePageContextTx(ctx, tx, page); err != nil {
			return nil, false, err
		}
	}
	return page, hasMore, nil
}

func (m *Manager) derivePageContextTx(ctx context.Context, tx storage.Tx, page []Row) error {
	earliest := page[0]
	var count int
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM chat_row
		 WHERE (role = 'user' OR origin = 'greeting')
		   AND (position < ? OR (position = ? AND id < ?))`,
		earliest.Position, earliest.Position, earliest.ID).Scan(&count); err != nil {
		return err
	}
	lastBoundary := ""
	err := tx.QueryRow(ctx,
		`SELECT id FROM chat_row
		 WHERE (role = 'user' OR origin = 'greeting')
		   AND (position < ? OR (position = ? AND id < ?))
		 ORDER BY position DESC, id DESC LIMIT 1`,
		earliest.Position, earliest.Position, earliest.ID).Scan(&lastBoundary)
	if err != nil && !errors.Is(err, storage.ErrNoRows) {
		return err
	}
	if errors.Is(err, storage.ErrNoRows) {
		lastBoundary = ""
	}
	deriveRowsWithContext(page, count, lastBoundary)
	return nil
}

// AllRows returns every committed row in (position, id) order with derived
// parent/turn fields. It is the full-chat read used by generation target and
// trigger resolution on long chats (never a bounded newest-page window).
func (m *Manager) AllRows(ctx context.Context, chatID string) ([]Row, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	var out []Row
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		rows, rerr := m.listAllRowsTx(ctx, tx)
		if rerr != nil {
			return rerr
		}
		deriveRows(rows)
		out = rows
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// GetRow returns one committed row with derived parent/turn fields.
func (m *Manager) GetRow(ctx context.Context, chatID, rowID string) (Row, error) {
	rowID = strings.TrimSpace(rowID)
	if rowID == "" {
		return Row{}, apperr.Validation("invalid row id", "row_id is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, err
	}
	defer sess.Release()
	var out Row
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		row, rerr := m.deriveRowTx(ctx, tx, rowID)
		if rerr != nil {
			return rerr
		}
		out = row
		return nil
	})
	if err != nil {
		return Row{}, err
	}
	return out, nil
}

// State returns the chat state snapshot: registry chat row, settings, newest
// rows ascending, and HasMoreRows. limit defaults to 50 (max 200).
func (m *Manager) State(ctx context.Context, chatID string, limit int) (ChatState, error) {
	limit = clampLimit(limit, 50, 200)
	chat, err := m.getChat(ctx, chatID)
	if err != nil {
		return ChatState{}, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return ChatState{}, err
	}
	defer sess.Release()
	var out ChatState
	out.Chat = chat
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		row, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		settings, err := settingsFromRow(row)
		if err != nil {
			return err
		}
		rows, hasMore, err := m.pageRowsTx(ctx, tx, nil, limit)
		if err != nil {
			return err
		}
		out.Settings = settings
		out.Rows = rows
		out.HasMoreRows = hasMore
		return nil
	})
	if err != nil {
		return ChatState{}, err
	}
	return out, nil
}

// RowsPage returns one ascending page of rows. A nil beforePosition returns
// the newest page; a non-nil cursor returns rows strictly older
// (position < beforePosition). limit defaults to 50 (max 200).
func (m *Manager) RowsPage(ctx context.Context, chatID string, beforePosition *int64, limit int) (RowPage, error) {
	limit = clampLimit(limit, 50, 200)
	if beforePosition != nil && *beforePosition < 0 {
		return RowPage{}, apperr.Validation("invalid rows page", "before_position must be >= 0")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return RowPage{}, err
	}
	defer sess.Release()
	var out RowPage
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		rows, hasMore, err := m.pageRowsTx(ctx, tx, beforePosition, limit)
		if err != nil {
			return err
		}
		out.Rows = rows
		out.HasMore = hasMore
		return nil
	})
	if err != nil {
		return RowPage{}, err
	}
	return out, nil
}
