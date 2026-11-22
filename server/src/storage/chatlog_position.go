// Chat turn ordering: midpoint moves with a ROW_NUMBER rebalance when the gap
// between neighbours drops below minPositionGap. ids never change.
package storage

import (
	"context"
	"database/sql"
	"fmt"
)

// MoveChatTurn reorders one turn by writing a new position: before
// beforeTurnID (0 = move to the end). Pure-SQL midpoint math:
//
//	top:    MIN(position) - 1000
//	bottom: MAX(position) + 1000
//	middle: (prev + next) / 2
//
// When the gap between neighbours drops below minPositionGap, the
// whole table is rebalanced (ROW_NUMBER()*1000) inside the same
// transaction and the move reapplied. Ids never change.
func (m *Manager) MoveChatTurn(ctx context.Context, chatID, turnID, beforeTurnID int64) error {
	if beforeTurnID == turnID {
		return nil // no-op: moving before itself
	}
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: move begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	var exists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM chatlog WHERE id = ?`, turnID).Scan(&exists); err != nil {
		return fmt.Errorf("storage: move lookup turn %d: %w", turnID, err)
	}
	if exists == 0 {
		return fmt.Errorf("storage: chat turn %d: %w", turnID, ErrNotFound)
	}
	if beforeTurnID != 0 {
		var targetExists int
		if err := tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM chatlog WHERE id = ?`, beforeTurnID).Scan(&targetExists); err != nil {
			return fmt.Errorf("storage: move lookup target %d: %w", beforeTurnID, err)
		}
		if targetExists == 0 {
			return fmt.Errorf("storage: chat turn %d: %w", beforeTurnID, ErrNotFound)
		}
	}

	// Two attempts: the first computes midpoint; if the gap is too
	// small it rebalances, and the second attempt uses fresh spacing.
	for attempt := 0; attempt < 2; attempt++ {
		var pos float64
		if beforeTurnID == 0 {
			// Bottom: after the current max.
			var maxPos sql.NullFloat64
			if err := tx.QueryRowContext(ctx,
				`SELECT MAX(position) FROM chatlog WHERE id != ?`, turnID).Scan(&maxPos); err != nil {
				return fmt.Errorf("storage: move max position: %w", err)
			}
			pos = maxPos.Float64 + positionSpacing
		} else {
			var nextPos float64
			if err := tx.QueryRowContext(ctx,
				`SELECT position FROM chatlog WHERE id = ?`, beforeTurnID).Scan(&nextPos); err != nil {
				return fmt.Errorf("storage: move next position: %w", err)
			}
			var prevPos sql.NullFloat64
			if err := tx.QueryRowContext(ctx,
				`SELECT MAX(position) FROM chatlog WHERE id != ? AND position < ?`,
				turnID, nextPos).Scan(&prevPos); err != nil {
				return fmt.Errorf("storage: move prev position: %w", err)
			}
			if !prevPos.Valid {
				// Top: before the current min.
				pos = nextPos - positionSpacing
			} else if nextPos-prevPos.Float64 < minPositionGap {
				if attempt == 0 {
					if err := rebalanceChatlogPositions(ctx, tx); err != nil {
						return err
					}
					continue // retry with fresh spacing
				}
				return fmt.Errorf("storage: positions exhausted after rebalance")
			} else {
				pos = (prevPos.Float64 + nextPos) / 2.0
			}
		}
		if _, err := tx.ExecContext(ctx,
			`UPDATE chatlog SET position = ? WHERE id = ?`, pos, turnID); err != nil {
			return fmt.Errorf("storage: move chat turn %d: %w", turnID, err)
		}
		return tx.Commit()
	}
	return fmt.Errorf("storage: move chat turn %d: unreachable", turnID)
}

// rebalanceChatlogPositions rewrites all positions to 1000, 2000, ...
// in display order (single statement, ROW_NUMBER window function).
func rebalanceChatlogPositions(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx,
		`WITH reindexed AS (
			SELECT id, ROW_NUMBER() OVER (ORDER BY position ASC, id ASC) * 1000.0 AS new_pos
			FROM chatlog
		)
		UPDATE chatlog SET position = (SELECT new_pos FROM reindexed WHERE reindexed.id = chatlog.id)`,
	); err != nil {
		return fmt.Errorf("storage: rebalance chatlog positions: %w", err)
	}
	return nil
}
