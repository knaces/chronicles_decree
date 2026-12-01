// Chat turn deletion: one row, a position-through-tail range (optionally with
// anchored image rows or a trailing orphan prompt), and the image-row helper
// that keeps SQLite parameter lists chunked.
package storage

import (
	"context"
	"database/sql"
	"encoding/json"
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

	if err := reanchorImagesForTurnsTx(ctx, tx, []int64{turnID}); err != nil {
		return err
	}
	if err := cleanParentIDsForTurnsTx(ctx, tx, []int64{turnID}); err != nil {
		return err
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

// reanchorImagesForTurnsTx moves images anchored to turns that are about to be
// deleted to the nearest surviving turn at a lower position (NULL when none).
// Call it before deleting the turns, inside the same transaction.
func reanchorImagesForTurnsTx(ctx context.Context, tx writeTx, turnIDs []int64) error {
	if len(turnIDs) == 0 {
		return nil
	}
	placeholders := make([]string, len(turnIDs))
	args := make([]any, len(turnIDs))
	for i, id := range turnIDs {
		placeholders[i] = "?"
		args[i] = id
	}
	type placedTurn struct {
		id       int64
		position float64
	}
	positions := make([]placedTurn, 0, len(turnIDs))
	for _, id := range turnIDs {
		var position float64
		err := tx.QueryRowContext(ctx, `SELECT position FROM chatlog WHERE id = ?`, id).Scan(&position)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return fmt.Errorf("storage: re-anchor image turns: %w", err)
		}
		positions = append(positions, placedTurn{id: id, position: position})
	}
	query := `SELECT id FROM chatlog WHERE position < ? AND id NOT IN (` +
		strings.Join(placeholders, ",") + `) ORDER BY position DESC, id DESC LIMIT 1`
	for _, turn := range positions {
		var anchor sql.NullInt64
		err := tx.QueryRowContext(ctx, query, append([]any{turn.position}, args...)...).Scan(&anchor)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("storage: re-anchor image turn %d: %w", turn.id, err)
		}
		var replacement any
		if anchor.Valid {
			replacement = anchor.Int64
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE image SET anchor_turn_id = ? WHERE anchor_turn_id = ?`,
			replacement, turn.id); err != nil {
			return fmt.Errorf("storage: re-anchor images for turn %d: %w", turn.id, err)
		}
	}
	return nil
}

// cleanParentIDsForTurnsTx removes about-to-be-deleted ids from every
// surviving row's parent_ids. parent_id is cleared by the self-FK
// (ON DELETE SET NULL); the JSON set has no FK and needs this sweep.
func cleanParentIDsForTurnsTx(ctx context.Context, tx writeTx, turnIDs []int64) error {
	if len(turnIDs) == 0 {
		return nil
	}
	dead := make(map[int64]bool, len(turnIDs))
	for _, id := range turnIDs {
		dead[id] = true
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, parent_ids FROM chatlog WHERE parent_ids <> '[]'`)
	if err != nil {
		return fmt.Errorf("storage: clean turn parents list: %w", err)
	}
	type update struct {
		id  int64
		raw string
	}
	var updates []update
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return fmt.Errorf("storage: clean turn parents scan: %w", err)
		}
		ids := decodeParentIDs(raw)
		kept := ids[:0]
		for _, parent := range ids {
			if !dead[parent] {
				kept = append(kept, parent)
			}
		}
		if len(kept) == len(ids) {
			continue
		}
		encoded := "[]"
		if len(kept) > 0 {
			b, err := json.Marshal(kept)
			if err != nil {
				_ = rows.Close()
				return err
			}
			encoded = string(b)
		}
		updates = append(updates, update{id: id, raw: encoded})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	for _, item := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE chatlog SET parent_ids = ? WHERE id = ?`, item.raw, item.id); err != nil {
			return fmt.Errorf("storage: clean turn parents update %d: %w", item.id, err)
		}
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
// position and, when asked, the image rows anchored to those turns, in one
// transaction. Asset files are the caller's concern (files are not SQL), so
// the deleted image rows (with paths) are returned for file cleanup.
func (m *Manager) DeleteChatTurnsFromPositionWithImages(ctx context.Context, chatID int64, position float64, includeImages bool) (turnIDs []int64, images []ImageRecord, err error) {
	return m.deleteChatTurnsFromPosition(ctx, chatID, position, includeImages)
}

func (m *Manager) deleteChatTurnsFromPosition(ctx context.Context, chatID int64, position float64, includeImages bool) (turnIDs []int64, images []ImageRecord, err error) {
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
	} else {
		// Keep the image rows: move them to the nearest surviving turn below
		// the deleted range (NULL when none), so no anchor goes dangling.
		if _, err := tx.ExecContext(ctx,
			`UPDATE image SET anchor_turn_id = (
			   SELECT id FROM chatlog WHERE position < ? ORDER BY position DESC, id DESC LIMIT 1
			 ) WHERE anchor_turn_id IN (SELECT id FROM chatlog WHERE position >= ?)`,
			position, position); err != nil {
			return nil, nil, fmt.Errorf("storage: delete turns re-anchor images: %w", err)
		}
	}
	if err := cleanParentIDsForTurnsTx(ctx, tx, ids); err != nil {
		return nil, nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM chatlog WHERE position >= ?`, position); err != nil {
		return nil, nil, fmt.Errorf("storage: delete turns: %w", err)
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
