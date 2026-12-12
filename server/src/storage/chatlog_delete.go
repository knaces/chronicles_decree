// Chat turn deletion: one row, a position-through-tail range, bounded
// (position, id) ranges used by turn delete and destructive regenerate
// (optionally with anchored image rows), and the image-row helper that keeps
// SQLite parameter lists chunked.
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
	// The nearest earlier row follows (position, id): a same-position survivor
	// with a smaller id counts, so position alone would skip it.
	query := `SELECT id FROM chatlog WHERE (position < ? OR (position = ? AND id < ?)) AND id NOT IN (` +
		strings.Join(placeholders, ",") + `) ORDER BY position DESC, id DESC LIMIT 1`
	for _, turn := range positions {
		var anchor sql.NullInt64
		boundArgs := append([]any{turn.position, turn.position, turn.id}, args...)
		err := tx.QueryRowContext(ctx, query, boundArgs...).Scan(&anchor)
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
	} else if err := reanchorImagesForTurnsTx(ctx, tx, ids); err != nil {
		// Keep the image rows: move them to the nearest surviving turn below
		// the deleted range (NULL when none), so no anchor goes dangling.
		return nil, nil, err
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

// TurnEdge identifies one chatlog row by the (position, id) ordering edge.
// A row id is identity only; every range comparison uses the pair.
type TurnEdge struct {
	Position float64
	ID       int64
}

// Lower/upper bound predicates. Kept as plain comparisons on position so
// idx_chatlog_position stays usable; values are always bound, never spliced.
const (
	turnAtOrAfterWhere = `(position > ? OR (position = ? AND id >= ?))`
	turnAfterWhere     = `(position > ? OR (position = ? AND id > ?))`
	turnBeforeWhere    = `(position < ? OR (position = ? AND id < ?))`
)

// DeleteChatTurnRange removes the turns in the half-open (position, id) range
// [lo, hi) in one transaction and returns the deleted ids in display order.
// A nil hi leaves the range unbounded above. With includeImages the image rows
// anchored to the deleted turns are removed and returned for file cleanup;
// otherwise they re-anchor to the nearest surviving turn below. The caller
// owns the commit consequences (leases, scroll, activity).
func (m *Manager) DeleteChatTurnRange(ctx context.Context, chatID int64, lo TurnEdge, hi *TurnEdge, includeImages bool) ([]int64, []ImageRecord, error) {
	where := turnAtOrAfterWhere
	args := []any{lo.Position, lo.Position, lo.ID}
	if hi != nil {
		where += ` AND ` + turnBeforeWhere
		args = append(args, hi.Position, hi.Position, hi.ID)
	}
	return m.deleteChatTurnsWhere(ctx, chatID, where, args, includeImages)
}

// DeleteChatTurnsAfter removes every turn strictly after the edge in
// (position, id) order in one transaction and returns the deleted ids in
// display order. It is the destructive-regenerate primitive: the edge row and
// everything before it survive.
func (m *Manager) DeleteChatTurnsAfter(ctx context.Context, chatID int64, edge TurnEdge, includeImages bool) ([]int64, []ImageRecord, error) {
	return m.deleteChatTurnsWhere(ctx, chatID, turnAfterWhere,
		[]any{edge.Position, edge.Position, edge.ID}, includeImages)
}

// deleteChatTurnsWhere selects, detaches, and deletes every row matching the
// predicate in one transaction. Images either go with the turns or re-anchor
// below them; surviving parent_ids lose the deleted ids and the self-FK nulls
// parent_id. The delete runs in chunks to stay under SQLite's parameter limit.
func (m *Manager) deleteChatTurnsWhere(ctx context.Context, chatID int64, where string, args []any, includeImages bool) ([]int64, []ImageRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, nil, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return nil, nil, fmt.Errorf("storage: delete turn range begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	rows, err := tx.QueryContext(ctx,
		`SELECT id FROM chatlog WHERE `+where+` ORDER BY position, id`, args...)
	if err != nil {
		return nil, nil, fmt.Errorf("storage: delete turn range list: %w", err)
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return nil, nil, fmt.Errorf("storage: delete turn range scan: %w", err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, nil, fmt.Errorf("storage: delete turn range rows: %w", err)
	}
	_ = rows.Close()
	if len(ids) == 0 {
		return nil, nil, nil
	}
	var images []ImageRecord
	if includeImages {
		images, err = deleteImagesForTurnsTx(ctx, tx, ids)
		if err != nil {
			return nil, nil, err
		}
	} else if err := reanchorImagesForTurnsTx(ctx, tx, ids); err != nil {
		return nil, nil, err
	}
	if err := cleanParentIDsForTurnsTx(ctx, tx, ids); err != nil {
		return nil, nil, err
	}
	const chunk = 400
	for start := 0; start < len(ids); start += chunk {
		end := min(start+chunk, len(ids))
		part := ids[start:end]
		placeholders := strings.TrimSuffix(strings.Repeat("?,", len(part)), ",")
		deleteArgs := make([]any, len(part))
		for i, id := range part {
			deleteArgs[i] = id
		}
		if _, err := tx.ExecContext(ctx,
			`DELETE FROM chatlog WHERE id IN (`+placeholders+`)`, deleteArgs...); err != nil {
			return nil, nil, fmt.Errorf("storage: delete turn range: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, nil, fmt.Errorf("storage: delete turn range commit: %w", err)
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
