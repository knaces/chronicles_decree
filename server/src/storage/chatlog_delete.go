// Chat turn deletion: one row, a position-through-tail range (optionally with
// anchored image rows or a trailing orphan prompt), and the image-row helper
// that keeps SQLite parameter lists chunked.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// DeleteChatTurn removes one chatlog row and re-anchors its images to the
// nearest remaining turn below it (NULL when no earlier turn exists). Image
// rows and files are retained; only the dead anchor changes. The turn read,
// re-anchor, and delete share one transaction.
func (m *Manager) DeleteChatTurn(ctx context.Context, chatID, turnID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: delete chat turn begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	var position float64
	err = tx.QueryRowContext(ctx,
		`SELECT position FROM chatlog WHERE id = ?`, turnID).Scan(&position)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	if err != nil {
		return fmt.Errorf("storage: delete chat turn %d: %w", turnID, err)
	}
	var anchor sql.NullInt64
	err = tx.QueryRowContext(ctx,
		`SELECT id FROM chatlog WHERE position < ? ORDER BY position DESC, id DESC LIMIT 1`,
		position).Scan(&anchor)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("storage: delete chat turn %d anchor: %w", turnID, err)
	}
	var replacement any
	if anchor.Valid {
		replacement = anchor.Int64
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE image SET anchor_turn_id = ? WHERE anchor_turn_id = ?`,
		replacement, turnID); err != nil {
		return fmt.Errorf("storage: delete chat turn %d re-anchor images: %w", turnID, err)
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM chatlog WHERE id = ?`, turnID)
	if err != nil {
		return fmt.Errorf("storage: delete chat turn %d: %w", turnID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: delete chat turn %d commit: %w", turnID, err)
	}
	return nil
}

// DeleteChatTurnsFromPosition removes every row at/after the given position
// in one transaction and returns the deleted ids in display order.
func (m *Manager) DeleteChatTurnsFromPosition(ctx context.Context, chatID int64, position float64) ([]int64, error) {
	ids, _, err := m.DeleteChatTurnsFromPositionWithImages(ctx, chatID, position, false)
	return ids, err
}

// DeleteChatTurnsFromPositionWithImages removes every turn at/after the
// position and, when asked, the image rows anchored to those turns â€” in one
// transaction. Asset files are the caller's concern (files are not SQL), so
// the deleted image rows (with paths) are returned for file cleanup.
func (m *Manager) DeleteChatTurnsFromPositionWithImages(ctx context.Context, chatID int64, position float64, includeImages bool) (turnIDs []int64, images []ImageRecord, err error) {
	return m.deleteChatTurnsFromPosition(ctx, chatID, position, includeImages, false)
}

// DeleteChatTurnsFromPositionWithOrphanPrompt also removes a trailing user
// prompt left without a reply, so a bulk delete acts as a rewind: deleting
// from an assistant reply through the newest turn drops the prompt that
// introduced it too, leaving the previous assistant reply as the tail.
// Still one transaction, including the orphan's anchored images.
func (m *Manager) DeleteChatTurnsFromPositionWithOrphanPrompt(ctx context.Context, chatID int64, position float64, includeImages bool) (turnIDs []int64, images []ImageRecord, err error) {
	return m.deleteChatTurnsFromPosition(ctx, chatID, position, includeImages, true)
}

func (m *Manager) deleteChatTurnsFromPosition(ctx context.Context, chatID int64, position float64, includeImages, dropOrphanPrompt bool) (turnIDs []int64, images []ImageRecord, err error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, nil, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	rows, err := tx.QueryContext(ctx,
		`SELECT id FROM chatlog WHERE position >= ? ORDER BY position, id`, position)
	if err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns list: %w", err)
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return nil, nil, fmt.Errorf("storage: delete turns scan: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, nil, fmt.Errorf("storage: delete turns rows: %w", err)
	}
	_ = rows.Close()
	if len(ids) == 0 {
		return nil, nil, nil
	}
	if includeImages {
		images, err = deleteImagesForTurnsTx(ctx, tx, ids)
		if err != nil {
			return nil, nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM chatlog WHERE position >= ?`, position); err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns: %w", err)
	}
	if dropOrphanPrompt {
		for {
			var id int64
			var role string
			err := tx.QueryRowContext(ctx,
				`SELECT id, role FROM chatlog ORDER BY position DESC, id DESC LIMIT 1`).Scan(&id, &role)
			if errors.Is(err, sql.ErrNoRows) {
				break
			}
			if err != nil {
				return nil, nil, fmt.Errorf("storage: delete orphan prompt: %w", err)
			}
			if role != "user" {
				break
			}
			if includeImages {
				removed, err := deleteImagesForTurnsTx(ctx, tx, []int64{id})
				if err != nil {
					return nil, nil, err
				}
				images = append(images, removed...)
			}
			if _, err := tx.ExecContext(ctx, `DELETE FROM chatlog WHERE id = ?`, id); err != nil {
				return nil, nil, fmt.Errorf("storage: delete orphan prompt: %w", err)
			}
			ids = append(ids, id)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns commit: %w", err)
	}
	return ids, images, nil
}

// deleteImagesForTurnsTx removes image rows anchored to any of the turns and
// returns the deleted rows. Chunked to stay well under SQLite's parameter
// limit.
func deleteImagesForTurnsTx(ctx context.Context, tx writeTx, turnIDs []int64) ([]ImageRecord, error) {
	const chunk = 400
	var deleted []ImageRecord
	for start := 0; start < len(turnIDs); start += chunk {
		end := start + chunk
		if end > len(turnIDs) {
			end = len(turnIDs)
		}
		part := turnIDs[start:end]
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(part)), ",")
		args := make([]any, 0, len(part))
		for _, id := range part {
			args = append(args, id)
		}
		rows, err := tx.QueryContext(ctx,
			`SELECT id, path FROM image WHERE anchor_turn_id IN (`+placeholders+`)`, args...)
		if err != nil {
			return nil, fmt.Errorf("storage: delete images list: %w", err)
		}
		var found []ImageRecord
		for rows.Next() {
			var rec ImageRecord
			var path sql.NullString
			if err := rows.Scan(&rec.ID, &path); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("storage: delete images scan: %w", err)
			}
			rec.Path = path.String
			found = append(found, rec)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("storage: delete images rows: %w", err)
		}
		_ = rows.Close()
		if len(found) == 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM image WHERE anchor_turn_id IN (`+placeholders+`)`, args...); err != nil {
			return nil, fmt.Errorf("storage: delete images: %w", err)
		}
		deleted = append(deleted, found...)
	}
	return deleted, nil
}
