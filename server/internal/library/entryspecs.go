package library

import (
	"context"
	"encoding/json"

	"chronicles-decree/server/internal/storage"
)

// EntrySpecs reads lorebook entry specs by book id. query selects the book id
// and the spec from the caller's own entry table; a non-empty bookID limits it
// to that book.
func EntrySpecs(ctx context.Context, tx storage.Tx, query, bookID string) (map[string][]json.RawMessage, error) {
	var args []any
	if bookID != "" {
		query += ` WHERE book_id = ?`
		args = append(args, bookID)
	}
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]json.RawMessage{}
	for rows.Next() {
		var id, spec string
		if err := rows.Scan(&id, &spec); err != nil {
			return nil, err
		}
		out[id] = append(out[id], json.RawMessage(spec))
	}
	return out, rows.Err()
}
