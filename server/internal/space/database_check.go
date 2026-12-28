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

	entry, release, err := m.pinFiles(accountID)
	if err != nil {
		return nil, err
	}
	defer release()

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

// pinFiles keeps an account's databases from being closed or deleted until
// release runs, without opening the space: entry is nil when it is closed.
func (m *Manager) pinFiles(accountID string) (entry *spaceEntry, release func(), err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.deleting[accountID] {
		return nil, nil, apperr.Busy("space is being deleted")
	}
	m.checking[accountID]++
	entry = m.spaces[accountID]
	if entry != nil {
		entry.busy++
	}
	return entry, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.checking[accountID]--; m.checking[accountID] == 0 {
			delete(m.checking, accountID)
		}
		if entry != nil && entry.busy > 0 {
			entry.busy--
		}
	}, nil
}
