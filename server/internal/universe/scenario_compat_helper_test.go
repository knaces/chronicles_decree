package universe_test

import (
	"context"

	"chronicles-decree/server/internal/storage"
)

func storageUpdateData(ctx context.Context, db *storage.DB, id, dataJSON string) error {
	return db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE universe SET data_json = ? WHERE id = ?`, dataJSON, id)
		return err
	})
}
