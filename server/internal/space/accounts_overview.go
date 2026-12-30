package space

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/usage"
)

// What an administrator learns about an account's space: counts and sizes,
// never names or content. Nothing here opens a closed space.

// DataDir is the folder that holds every account's space.
func (m *Manager) DataDir() string { return m.dataDir }

// Load returns the generation work of the accounts that have any.
func (m *Manager) Load() map[string]generation.Load {
	m.mu.Lock()
	open := make(map[string]*Space, len(m.spaces))
	for id, entry := range m.spaces {
		open[id] = entry.space
	}
	m.mu.Unlock()
	out := map[string]generation.Load{}
	for id, sp := range open {
		if load := sp.Generation.Load(); load.Running+load.Waiting > 0 {
			out[id] = load
		}
	}
	return out
}

// StopWork cancels an account's running and waiting generation work.
func (m *Manager) StopWork(ctx context.Context, accountID string) error {
	m.mu.Lock()
	entry := m.spaces[accountID]
	if entry != nil {
		entry.busy++
	}
	m.mu.Unlock()
	if entry == nil {
		return nil
	}
	defer m.releaseFunc(entry)()
	return entry.space.Generation.StopAll(ctx)
}

// AccountSize counts an account's chats and the bytes of its media.
func (m *Manager) AccountSize(ctx context.Context, accountID string) (chats int, mediaBytes int64, err error) {
	if err := validateAccountID(accountID); err != nil {
		return 0, 0, err
	}
	ids, err := m.chatFiles(accountID)
	if err != nil {
		return 0, 0, err
	}
	used, err := media.Measure(ctx, MediaDir(m.dataDir, accountID))
	return len(ids), used.Total(), err
}

func (m *Manager) chatFiles(accountID string) ([]string, error) {
	entries, err := os.ReadDir(ChatDir(m.dataDir, accountID))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	var ids []string
	for _, e := range entries {
		if id, ok := chatIDFromPath(e.Name()); ok {
			ids = append(ids, id)
		}
	}
	return ids, nil
}

// AccountUsage totals the recorded model calls of an account: those of its
// chats and those of none.
func (m *Manager) AccountUsage(ctx context.Context, accountID string) (usage.UsageTotals, error) {
	var out usage.UsageTotals
	if err := validateAccountID(accountID); err != nil {
		return out, err
	}
	entry, release, err := m.pinFiles(accountID)
	if err != nil {
		return out, err
	}
	defer release()
	ids, err := m.chatFiles(accountID)
	if err != nil {
		return out, err
	}
	for _, id := range append([]string{""}, ids...) {
		var totals usage.UsageTotals
		if entry != nil {
			totals, err = entry.space.Usage.Totals(ctx, id)
		} else {
			path := ProfileDBPath(m.dataDir, accountID)
			if id != "" {
				path = filepath.Join(ChatDir(m.dataDir, accountID), "Chat_"+id+".db")
			}
			err = storage.ReadFile(ctx, path, func(tx storage.Tx) error {
				totals, err = usage.TotalsTx(ctx, tx)
				return err
			})
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return out, err
		}
		out.Merge(totals)
	}
	return out, nil
}
