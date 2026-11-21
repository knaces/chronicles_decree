// Universe reference migration for in-place renames.
package storage

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// UniverseRenameReport counts the references moved by RenameUniverseReferences.
type UniverseRenameReport struct {
	Chats      int `json:"chats"`
	Overrides  int `json:"overrides"`
	Characters int `json:"characters"`
}

// RenameUniverseReferences updates every name-keyed reference after a universe
// rename: chat `universe.name` settings, the profile `universe_override` row,
// and imported character rows whose source is `universe:<old>`.
//
// Per-chat databases cannot share one transaction, so the chats are updated
// first with rollback on failure; the profile changes (override + characters)
// then commit in one transaction. Callers run this immediately after the
// universe folder move and revert the folder if it fails.
func (m *Manager) RenameUniverseReferences(ctx context.Context, oldName, newName string) (UniverseRenameReport, error) {
	report := UniverseRenameReport{}
	oldName = strings.TrimSpace(oldName)
	newName = strings.TrimSpace(newName)
	if oldName == "" || newName == "" {
		return report, fmt.Errorf("storage: rename needs both universe names")
	}
	if oldName == newName {
		return report, nil
	}

	// Validate the override target before touching any database. A profile can
	// only hold one override per universe.
	overrides, err := m.ListUniverseOverrides(ctx)
	if err != nil {
		return report, err
	}
	hasOld, hasNew := false, false
	for _, rec := range overrides {
		switch rec.Universe {
		case oldName:
			hasOld = true
		case newName:
			hasNew = true
		}
	}
	if hasOld && hasNew {
		return report, fmt.Errorf("storage: universe override for %q already exists: %w", newName, ErrInUse)
	}

	ids, err := m.ChatIDs(ctx)
	if err != nil {
		return report, err
	}
	updated := make([]int64, 0, len(ids))
	for _, id := range ids {
		settings, err := m.GetUniverseSettings(ctx, id)
		if err != nil {
			m.rollbackUniverseChats(ctx, updated, oldName)
			return report, err
		}
		if strings.TrimSpace(settings["universe.name"]) != oldName {
			continue
		}
		if err := m.SetUniverseSetting(ctx, id, "universe.name", newName); err != nil {
			m.rollbackUniverseChats(ctx, updated, oldName)
			return report, err
		}
		updated = append(updated, id)
		report.Chats++
	}

	now := time.Now().UnixMilli()
	tx, err := m.core.BeginTx(ctx, nil)
	if err != nil {
		m.rollbackUniverseChats(ctx, updated, oldName)
		return report, fmt.Errorf("storage: rename references begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // no-op after commit
	res, err := tx.ExecContext(ctx,
		`UPDATE universe_override SET universe = ?, updated_at = ? WHERE universe = ?`,
		newName, now, oldName)
	if err != nil {
		m.rollbackUniverseChats(ctx, updated, oldName)
		return report, fmt.Errorf("storage: rename universe override: %w", err)
	}
	if n, err := res.RowsAffected(); err == nil {
		report.Overrides = int(n)
	}
	res, err = tx.ExecContext(ctx,
		`UPDATE character SET source = ?, updated_at = ? WHERE source = ?`,
		"universe:"+newName, now, "universe:"+oldName)
	if err != nil {
		m.rollbackUniverseChats(ctx, updated, oldName)
		return report, fmt.Errorf("storage: rename character source: %w", err)
	}
	if n, err := res.RowsAffected(); err == nil {
		report.Characters = int(n)
	}
	if err := tx.Commit(); err != nil {
		m.rollbackUniverseChats(ctx, updated, oldName)
		return report, fmt.Errorf("storage: rename references commit: %w", err)
	}
	return report, nil
}

func (m *Manager) rollbackUniverseChats(ctx context.Context, ids []int64, oldName string) {
	for _, id := range ids {
		_ = m.SetUniverseSetting(ctx, id, "universe.name", oldName)
	}
}
