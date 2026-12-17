package chat

import (
	"context"

	"chronicles-decree/server/internal/compress"
)

// StoredCompressionTurns lists turn ids in a registered chat that carry stored
// compressed state or a compression lease, ordered deterministically by turn
// id, for explicit clear and maintenance callers. It acquires an existing chat
// session (never creating files) and delegates the storage query to compress.
// Missing chats/data return typed NotFound.
func (m *Manager) StoredCompressionTurns(ctx context.Context, chatID string) ([]string, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return nil, err
	}
	defer sess.Release()
	return compress.StoredTurns(ctx, sess.DB)
}
