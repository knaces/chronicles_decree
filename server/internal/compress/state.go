package compress

import (
	"context"

	"chronicles-decree/server/internal/storage"
)

// MarkAgainTx marks compressed texts to be written again: without a time they
// are candidates of a scan, and prompts use them until then. Texts of the model
// keep are left alone.
func MarkAgainTx(ctx context.Context, tx storage.Tx, turnIDs []string, keep string) (int, error) {
	marked := 0
	for _, id := range turnIDs {
		changed, err := storage.ExecCAS(ctx, tx,
			`UPDATE chat_row SET compressed_at = 0 WHERE id = ? AND compressed_text <> '' AND compressed_model <> ?`, id, keep)
		if err != nil {
			return 0, err
		}
		if changed {
			marked++
		}
	}
	return marked, nil
}
