package chat

import (
	"context"

	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/storage"
)

// CompressAgain marks the compressed texts of these rows to be written again
// and returns how many. One the user or a command wrote stays as it is.
func (m *Manager) CompressAgain(ctx context.Context, chatID string, rowIDs []string) (int, error) {
	marked := 0
	err := m.WriteTx(ctx, chatID, func(tx storage.Tx) (err error) {
		marked, err = compress.MarkAgainTx(ctx, tx, rowIDs, compressedByHand)
		return err
	})
	return marked, err
}
