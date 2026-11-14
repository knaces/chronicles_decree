// Chat lorebook repo (the chat-specific lorebook table in
// Chat_[ID].db). This is the usernotes lorebook consumed by the
// lorebook engine.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// ChatLorebook is one chat-specific lorebook row. Config is the JSON
// lorebooks.Spec; storage deliberately stays schema-agnostic.
type ChatLorebook struct {
	ID      int64
	Name    string
	Config  string
	Enabled bool
}

// ListChatLorebook returns the chat's lorebook in id order.
func (m *Manager) ListChatLorebook(ctx context.Context, chatID int64) ([]ChatLorebook, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT id, name, config, enabled FROM lorebook ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list chat lorebook: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []ChatLorebook{}
	for rows.Next() {
		var e ChatLorebook
		var enabled int
		if err := rows.Scan(&e.ID, &e.Name, &e.Config, &enabled); err != nil {
			return nil, fmt.Errorf("storage: scan chat lorebook: %w", err)
		}
		e.Enabled = enabled != 0
		out = append(out, e)
	}
	return out, rows.Err()
}

// GetChatLorebookByName returns one row by name.
func (m *Manager) GetChatLorebookByName(ctx context.Context, chatID int64, name string) (ChatLorebook, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, err
	}
	var e ChatLorebook
	var enabled int
	err = db.QueryRowContext(ctx,
		`SELECT id, name, config, enabled FROM lorebook WHERE name = ?`, name).
		Scan(&e.ID, &e.Name, &e.Config, &enabled)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatLorebook{}, fmt.Errorf("storage: chat lorebook %q: %w", name, ErrNotFound)
	}
	if err != nil {
		return ChatLorebook{}, fmt.Errorf("storage: get chat lorebook %q: %w", name, err)
	}
	e.Enabled = enabled != 0
	return e, nil
}

// PutChatLorebook upserts one row by name.
func (m *Manager) PutChatLorebook(ctx context.Context, chatID int64, e ChatLorebook) (ChatLorebook, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, err
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO lorebook (name, config, enabled) VALUES (?, ?, ?)
		 ON CONFLICT (name) DO UPDATE SET config=excluded.config, enabled=excluded.enabled`,
		e.Name, e.Config, boolInt(e.Enabled),
	); err != nil {
		return ChatLorebook{}, fmt.Errorf("storage: put chat lorebook %q: %w", e.Name, err)
	}
	return m.GetChatLorebookByName(ctx, chatID, e.Name)
}

// ReplaceChatLorebooks replaces every entry in one chat book.
func (m *Manager) ReplaceChatLorebooks(ctx context.Context, chatID int64, rows []ChatLorebook) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: replace chat lorebooks: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM lorebook`); err != nil {
		return fmt.Errorf("storage: clear chat lorebooks: %w", err)
	}
	for _, rec := range rows {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO lorebook (name, config, enabled) VALUES (?, ?, ?)`,
			rec.Name, rec.Config, boolInt(rec.Enabled),
		); err != nil {
			return fmt.Errorf("storage: replace chat lorebook %q: %w", rec.Name, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: commit chat lorebooks: %w", err)
	}
	return nil
}

// AddChatLorebook inserts one entry and returns it with its id.
func (m *Manager) AddChatLorebook(ctx context.Context, chatID int64, e ChatLorebook) (ChatLorebook, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, err
	}
	res, err := db.ExecContext(ctx,
		`INSERT INTO lorebook (name, config, enabled) VALUES (?, ?, ?)`,
		e.Name, e.Config, boolInt(e.Enabled),
	)
	if err != nil {
		return ChatLorebook{}, fmt.Errorf("storage: add chat lorebook: %w", err)
	}
	e.ID, err = res.LastInsertId()
	if err != nil {
		return ChatLorebook{}, fmt.Errorf("storage: add chat lorebook id: %w", err)
	}
	return e, nil
}

// UpdateChatLorebook replaces one entry's mutable fields.
func (m *Manager) UpdateChatLorebook(ctx context.Context, chatID, entryID int64, e ChatLorebook) (ChatLorebook, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatLorebook{}, err
	}
	res, err := db.ExecContext(ctx,
		`UPDATE lorebook SET name=?, config=?, enabled=? WHERE id=?`,
		e.Name, e.Config, boolInt(e.Enabled), entryID,
	)
	if err != nil {
		return ChatLorebook{}, fmt.Errorf("storage: update chat lorebook %d: %w", entryID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ChatLorebook{}, fmt.Errorf("storage: chat lorebook %d: %w", entryID, ErrNotFound)
	}
	e.ID = entryID
	return e, nil
}

// DeleteChatLorebook removes one entry by id.
func (m *Manager) DeleteChatLorebook(ctx context.Context, chatID, entryID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `DELETE FROM lorebook WHERE id = ?`, entryID)
	if err != nil {
		return fmt.Errorf("storage: delete chat lorebook %d: %w", entryID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat lorebook %d: %w", entryID, ErrNotFound)
	}
	return nil
}

// DeleteChatLorebookByName removes one entry by unique name.
func (m *Manager) DeleteChatLorebookByName(ctx context.Context, chatID int64, name string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `DELETE FROM lorebook WHERE name = ?`, name)
	if err != nil {
		return fmt.Errorf("storage: delete chat lorebook %q: %w", name, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: chat lorebook %q: %w", name, ErrNotFound)
	}
	return nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
