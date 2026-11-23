// Chat favorites repo (per-chat starred lorebook references in
// Chat_[ID].db). A row points at an entry in the chat, universe, or an
// attached user book; the entry itself stays in its owning lorebook.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// ChatFavoriteRecord is one starred reference.
type ChatFavoriteRecord struct {
	ID        int64
	Scope     string
	Book      string
	Name      string
	Position  int64
	CreatedAt int64
}

// ListChatFavorites returns the chat's starred references in panel order.
func (m *Manager) ListChatFavorites(ctx context.Context, chatID int64) ([]ChatFavoriteRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT id, scope, book, name, position, created_at
		   FROM chat_favorite ORDER BY position, id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list chat favorites: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []ChatFavoriteRecord{}
	for rows.Next() {
		var rec ChatFavoriteRecord
		if err := rows.Scan(&rec.ID, &rec.Scope, &rec.Book, &rec.Name, &rec.Position, &rec.CreatedAt); err != nil {
			return nil, fmt.Errorf("storage: scan chat favorite: %w", err)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// CountChatFavorites reports how many references the chat has.
func (m *Manager) CountChatFavorites(ctx context.Context, chatID int64) (int, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	var count int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM chat_favorite`).Scan(&count); err != nil {
		return 0, fmt.Errorf("storage: count chat favorites: %w", err)
	}
	return count, nil
}

// AddChatFavorite inserts one reference (idempotent on scope/book/name).
func (m *Manager) AddChatFavorite(ctx context.Context, chatID int64, scope, book, name string) (ChatFavoriteRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return ChatFavoriteRecord{}, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return ChatFavoriteRecord{}, fmt.Errorf("storage: add chat favorite begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // no-op after commit
	var position int64
	if err := tx.QueryRowContext(ctx,
		`SELECT COALESCE(MAX(position), 0) + 1000 FROM chat_favorite`).Scan(&position); err != nil {
		return ChatFavoriteRecord{}, fmt.Errorf("storage: chat favorite position: %w", err)
	}
	now := time.Now().Unix()
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO chat_favorite (scope, book, name, position, created_at)
		 VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(scope, book, name) DO NOTHING`,
		scope, book, name, position, now); err != nil {
		return ChatFavoriteRecord{}, fmt.Errorf("storage: add chat favorite %s/%s/%s: %w", scope, book, name, err)
	}
	var rec ChatFavoriteRecord
	err = tx.QueryRowContext(ctx,
		`SELECT id, scope, book, name, position, created_at
		   FROM chat_favorite WHERE scope = ? AND book = ? AND name = ?`,
		scope, book, name).
		Scan(&rec.ID, &rec.Scope, &rec.Book, &rec.Name, &rec.Position, &rec.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ChatFavoriteRecord{}, fmt.Errorf("storage: chat favorite %s/%s/%s: %w", scope, book, name, ErrNotFound)
	}
	if err != nil {
		return ChatFavoriteRecord{}, fmt.Errorf("storage: read chat favorite: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return ChatFavoriteRecord{}, fmt.Errorf("storage: add chat favorite commit: %w", err)
	}
	return rec, nil
}

// DeleteChatFavorite removes one reference by id (missing is a no-op).
func (m *Manager) DeleteChatFavorite(ctx context.Context, chatID, id int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM chat_favorite WHERE id = ?`, id); err != nil {
		return fmt.Errorf("storage: delete chat favorite %d: %w", id, err)
	}
	return nil
}

// ReorderChatFavorites writes the given ids in panel order. Unlisted rows keep
// their relative order after the listed ones.
func (m *Manager) ReorderChatFavorites(ctx context.Context, chatID int64, ids []int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: reorder chat favorites begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // no-op after commit
	// Move every row out of the way first so unlisted rows end up after the
	// listed order without dynamic NOT IN placeholders.
	if _, err := tx.ExecContext(ctx,
		`UPDATE chat_favorite SET position = position + 1000000`); err != nil {
		return fmt.Errorf("storage: reorder chat favorites shift: %w", err)
	}
	seen := make(map[int64]bool, len(ids))
	position := int64(0)
	for _, id := range ids {
		if id <= 0 || seen[id] {
			continue
		}
		seen[id] = true
		position += 1000
		if _, err := tx.ExecContext(ctx,
			`UPDATE chat_favorite SET position = ? WHERE id = ?`, position, id); err != nil {
			return fmt.Errorf("storage: reorder chat favorite %d: %w", id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: reorder chat favorites commit: %w", err)
	}
	return nil
}
