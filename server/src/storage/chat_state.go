// Chat state notes repo (chat_state table in Chat_[ID].db). The chat
// package owns validation/render semantics; this is SQL only.
package storage

import (
	"context"
	"fmt"
)

// ChatStateRecord is one named chat-state note row.
type ChatStateRecord struct {
	ID       int64
	Name     string
	Note     string
	Text     string
	Section  string
	Order    int
	Enabled  bool
	Writable bool
}

// ListChatState returns the chat's state notes in render order.
func (m *Manager) ListChatState(ctx context.Context, chatID int64) ([]ChatStateRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT id, name, note, text, section, ord, enabled, writable
		 FROM chat_state ORDER BY ord, name`)
	if err != nil {
		return nil, fmt.Errorf("storage: list chat state: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []ChatStateRecord
	for rows.Next() {
		var rec ChatStateRecord
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Note, &rec.Text,
			&rec.Section, &rec.Order, &rec.Enabled, &rec.Writable); err != nil {
			return nil, fmt.Errorf("storage: scan chat state: %w", err)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// ReplaceChatState replaces the whole note list in one transaction.
func (m *Manager) ReplaceChatState(ctx context.Context, chatID int64, records []ChatStateRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: state begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx, `DELETE FROM chat_state`); err != nil {
		return fmt.Errorf("storage: clear chat state: %w", err)
	}
	stmt, err := tx.PrepareContext(ctx,
		`INSERT INTO chat_state (name, note, text, section, ord, enabled, writable)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return fmt.Errorf("storage: prepare chat state insert: %w", err)
	}
	defer func() { _ = stmt.Close() }()
	for _, rec := range records {
		if _, err := stmt.ExecContext(ctx, rec.Name, rec.Note, rec.Text,
			rec.Section, rec.Order, rec.Enabled, rec.Writable); err != nil {
			return fmt.Errorf("storage: insert chat state %q: %w", rec.Name, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: state commit: %w", err)
	}
	return nil
}

// PutChatState upserts one note by name.
func (m *Manager) PutChatState(ctx context.Context, chatID int64, rec ChatStateRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO chat_state (name, note, text, section, ord, enabled, writable)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(name) DO UPDATE SET
			note=excluded.note, text=excluded.text, section=excluded.section,
			ord=excluded.ord, enabled=excluded.enabled, writable=excluded.writable`,
		rec.Name, rec.Note, rec.Text, rec.Section, rec.Order, rec.Enabled, rec.Writable,
	); err != nil {
		return fmt.Errorf("storage: put chat state %q: %w", rec.Name, err)
	}
	return nil
}

// DeleteChatState removes one note by name (missing names are a no-op).
func (m *Manager) DeleteChatState(ctx context.Context, chatID int64, name string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM chat_state WHERE name=?`, name); err != nil {
		return fmt.Errorf("storage: delete chat state %q: %w", name, err)
	}
	return nil
}
