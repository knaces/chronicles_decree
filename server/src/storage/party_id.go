package storage

import (
	"context"
	"fmt"
)

// NextPartyID reserves a monotonic party member id for this chat.
func (m *Manager) NextPartyID(ctx context.Context, chatID int64) (int64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("storage: party id begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	id, err := nextPartyIDTx(ctx, tx)
	if err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: party id commit: %w", err)
	}
	return id, nil
}
