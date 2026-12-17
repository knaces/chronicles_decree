package chat

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// ValidateBoundaryRowTx verifies that rowID exists in chat_row and is a turn
// boundary (user role or greeting origin) using the caller's chat transaction.
// Missing rows return NotFound; non-boundary rows return Validation. Callers
// hold the per-chat session lock like other tx-scoped owner helpers.
func (m *Manager) ValidateBoundaryRowTx(ctx context.Context, tx storage.Tx, rowID string) error {
	if tx == nil {
		return apperr.Internal(errors.New("chat: transaction is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	id := strings.TrimSpace(rowID)
	if id == "" {
		return apperr.Validation("invalid boundary row", "row id is required")
	}
	var role, origin string
	err := tx.QueryRow(ctx, `SELECT role, origin FROM chat_row WHERE id = ?`, id).Scan(&role, &origin)
	if errors.Is(err, storage.ErrNoRows) {
		return apperr.NotFound("chat row not found")
	}
	if err != nil {
		return err
	}
	if role != "user" && origin != "greeting" {
		return apperr.Validation("invalid boundary row", "row is not a turn boundary")
	}
	return nil
}

// LatestBoundaryRowIDTx returns the newest boundary row id in the caller's
// chat transaction, or nil when the chat has no boundary rows. It never falls
// back to non-boundary rows.
func (m *Manager) LatestBoundaryRowIDTx(ctx context.Context, tx storage.Tx) (*string, error) {
	if tx == nil {
		return nil, apperr.Internal(errors.New("chat: transaction is required"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	var id string
	err := tx.QueryRow(ctx,
		`SELECT id FROM chat_row WHERE role = 'user' OR origin = 'greeting'
		 ORDER BY position DESC, id DESC LIMIT 1`).Scan(&id)
	if errors.Is(err, storage.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &id, nil
}
