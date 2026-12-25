package space

import (
	"context"
	"path/filepath"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// CheckDatabase checks one account's profile or chat database and returns the
// problems found. It satisfies backup's database check hook. The manager lock
// covers only the pin, so requests keep running during the check; an open space
// checks through its handles and a closed one checks the file. Account delete
// reports Busy meanwhile.
func (m *Manager) CheckDatabase(ctx context.Context, accountID, dbPath string) ([]string, error) {
	if err := validateAccountID(accountID); err != nil {
		return nil, err
	}
	profilePath, err := filepath.Abs(ProfileDBPath(m.dataDir, accountID))
	if err != nil {
		return nil, err
	}
	path, err := filepath.Abs(dbPath)
	if err != nil {
		return nil, err
	}
	isProfile := path == profilePath
	if !isProfile {
		if path, err = m.confineChatPath(accountID, dbPath); err != nil {
			return nil, err
		}
	}

	m.mu.Lock()
	if m.deleting[accountID] {
		m.mu.Unlock()
		return nil, apperr.Busy("space is being deleted")
	}
	m.checking[accountID]++
	entry := m.spaces[accountID]
	if entry != nil {
		entry.busy++
	}
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.checking[accountID]--; m.checking[accountID] == 0 {
			delete(m.checking, accountID)
		}
		if entry != nil && entry.busy > 0 {
			entry.busy--
		}
	}()

	if entry == nil {
		return storage.QuickCheckFile(ctx, path)
	}
	if isProfile {
		return entry.space.DB.QuickCheck(ctx)
	}
	id, ok := chatIDFromPath(path)
	if !ok {
		return nil, apperr.Validation("invalid chat path", "chat database name is not valid")
	}
	return entry.space.Chats.QuickCheck(ctx, id)
}
