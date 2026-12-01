// Debug payload cleanup (chat DB). Exact provider requests are opt-in and
// stored inside chatlog JSON metadata; this removes them without touching text
// or the rest of the metadata.
package storage

import (
	"context"
	"encoding/json"
	"fmt"
)

// ClearPromptRequests removes stored provider request bodies from every
// committed turn in one chat. It returns the number of prompt records that
// carried a request.
func (m *Manager) ClearPromptRequests(ctx context.Context, chatID int64) (int, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return 0, fmt.Errorf("storage: clear payloads begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	cleared := 0
	if n, err := clearTurnRequests(ctx, tx); err != nil {
		return 0, err
	} else {
		cleared += n
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: clear payloads commit: %w", err)
	}
	return cleared, nil
}

func clearTurnRequests(ctx context.Context, tx writeTx) (int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id, meta FROM chatlog WHERE meta != ''`)
	if err != nil {
		return 0, fmt.Errorf("storage: clear payloads select turns: %w", err)
	}
	defer func() { _ = rows.Close() }()
	type update struct {
		id   int64
		meta string
	}
	var updates []update
	cleared := 0
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err != nil {
			return 0, fmt.Errorf("storage: clear payloads scan turn: %w", err)
		}
		meta, changed := stripMetaRequest(raw)
		if !changed {
			continue
		}
		updates = append(updates, update{id: id, meta: meta})
		cleared++
	}
	if err := rows.Err(); err != nil {
		return 0, fmt.Errorf("storage: clear payloads turns: %w", err)
	}
	for _, u := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE chatlog SET meta = ? WHERE id = ?`, u.meta, u.id); err != nil {
			return 0, fmt.Errorf("storage: clear payloads update turn %d: %w", u.id, err)
		}
	}
	return cleared, nil
}

// stripMetaRequest removes prompt.request* keys from a TurnMeta JSON blob.
func stripMetaRequest(raw string) (string, bool) {
	if raw == "" {
		return raw, false
	}
	var meta map[string]any
	if err := json.Unmarshal([]byte(raw), &meta); err != nil {
		return raw, false
	}
	prompt, ok := meta["prompt"].(map[string]any)
	if !ok {
		return raw, false
	}
	changed := false
	for _, key := range []string{"request", "request_bytes", "request_truncated"} {
		if _, ok := prompt[key]; ok {
			delete(prompt, key)
			changed = true
		}
	}
	if !changed {
		return raw, false
	}
	out, err := json.Marshal(meta)
	if err != nil {
		return raw, false
	}
	return string(out), true
}
