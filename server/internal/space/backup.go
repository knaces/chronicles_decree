package space

import (
	"context"
	"fmt"

	"chronicles-decree/server/internal/storage"
)

// SnapshotProfile writes a consistent snapshot of one account's profile
// database to destPath. It satisfies backup.ProfileSnapshotter: an open space
// snapshots through its existing handle under the manager lock so an idle
// close cannot race; a closed space copies the checkpointed profile.db (and
// any WAL/SHM sidecars) next to destPath. A missing profile returns nil.
func (m *Manager) SnapshotProfile(ctx context.Context, accountID, destPath string) error {
	if err := validateAccountID(accountID); err != nil {
		return err
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	if entry, ok := m.spaces[accountID]; ok && entry.space != nil && entry.space.DB != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := entry.space.DB.SnapshotTo(ctx, destPath); err != nil {
			return fmt.Errorf("space: snapshot profile %q: %w", accountID, err)
		}
		return nil
	}

	src := ProfileDBPath(m.dataDir, accountID)
	if err := storage.CopyClosedDB(ctx, src, destPath); err != nil {
		return fmt.Errorf("space: snapshot profile %q: %w", accountID, err)
	}
	return nil
}
