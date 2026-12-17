package compress

import (
	"context"

	"chronicles-decree/server/internal/storage"
)

// StoredTurns lists turn ids in a chat database that currently carry stored
// compressed state or a compression lease, ordered deterministically by turn
// id. It is the read-only listing used by clear and maintenance callers; rows
// and leases are never mutated.
func StoredTurns(ctx context.Context, db *storage.DB) ([]string, error) {
	out := []string{}
	err := db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx,
			`SELECT id AS turn_id
			 FROM chat_row
			 WHERE compressed_text != '' OR compressed_at != 0 OR compressed_model != ''
			 UNION
			 SELECT turn_id
			 FROM compression_lease
			 ORDER BY turn_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var turnID string
			if err := rows.Scan(&turnID); err != nil {
				return err
			}
			out = append(out, turnID)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}
