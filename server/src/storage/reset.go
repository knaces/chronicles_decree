// Profile reset: destructive clearing of profile-owned content.
package storage

import (
	"context"
	"fmt"
)

// ResetProfileContent clears every profile-owned definition and library table
// in one transaction. Connections, APIs, and secrets are kept unless
// clearConnections is set; the user identity row always stays.
func (m *Manager) ResetProfileContent(ctx context.Context, clearConnections bool) error {
	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: reset profile begin: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	tables := []string{
		"universe_character", "universe", "character", "promptbook",
		"lorebook", "lorebook_book", "quick_reply", "universe_override",
		"profile_defaults", "media",
	}
	if clearConnections {
		tables = append(tables, "connections", "api", "secret")
	}
	for _, table := range tables {
		if _, err := tx.ExecContext(ctx, `DELETE FROM `+table); err != nil {
			return fmt.Errorf("storage: reset %s: %w", table, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: reset profile commit: %w", err)
	}
	return nil
}
