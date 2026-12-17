package space

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// SnapshotChat writes a consistent snapshot of one chat database to destPath.
// It satisfies backup's chat snapshot hook: an open account space snapshots
// through Space.Chats when the chat id parses from Chat_<id>.db, else copies
// the closed file and present regular WAL/SHM sidecars. A missing source
// returns nil.
func (m *Manager) SnapshotChat(ctx context.Context, accountID, chatPath, destPath string) error {
	if err := validateAccountID(accountID); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	cleanPath, err := m.confineChatPath(accountID, chatPath)
	if err != nil {
		return err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}

	if entry, ok := m.spaces[accountID]; ok && entry.space != nil && entry.space.Chats != nil {
		if id, ok := chatIDFromPath(cleanPath); ok {
			if _, err := entry.space.Chats.Path(id); err == nil {
				if err := ctx.Err(); err != nil {
					return err
				}
				if err := entry.space.Chats.Snapshot(ctx, id, cleanPath, destPath); err != nil {
					return fmt.Errorf("space: snapshot chat %q for %q: %w", id, accountID, err)
				}
				return nil
			}
		}
	}
	if err := storage.CopyClosedDB(ctx, cleanPath, destPath); err != nil {
		return fmt.Errorf("space: snapshot chat for %q: %w", accountID, err)
	}
	return nil
}

// confineChatPath resolves chatPath and requires it to be a direct child of
// the account's chat directory so a chat snapshot cannot address another space.
func (m *Manager) confineChatPath(accountID, chatPath string) (string, error) {
	if strings.TrimSpace(chatPath) == "" {
		return "", apperr.Validation("invalid chat path", "chat path is required")
	}
	chatsDir, err := filepath.Abs(ChatDir(m.dataDir, accountID))
	if err != nil {
		return "", fmt.Errorf("space: resolve chat directory for %q: %w", accountID, err)
	}
	abs, err := filepath.Abs(chatPath)
	if err != nil {
		return "", apperr.Validation("invalid chat path", "chat path must be inside the account chat directory")
	}
	rel, err := filepath.Rel(chatsDir, abs)
	if err != nil || rel == "." || rel == ".." || filepath.IsAbs(rel) ||
		strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.Dir(abs) != chatsDir {
		return "", apperr.Validation("invalid chat path", "chat path must be a direct file inside the account chat directory")
	}
	return abs, nil
}

// chatIDFromPath extracts <id> from Chat_<id>.db.
func chatIDFromPath(chatPath string) (string, bool) {
	base := filepath.Base(chatPath)
	if !strings.HasPrefix(base, "Chat_") || !strings.HasSuffix(base, ".db") {
		return "", false
	}
	id := strings.TrimSuffix(strings.TrimPrefix(base, "Chat_"), ".db")
	if id == "" {
		return "", false
	}
	return id, true
}
