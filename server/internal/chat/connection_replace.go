package chat

import (
	"context"
	"encoding/json"
	"maps"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// ReplaceConnection puts connection to wherever the chat's settings name from.
// extra does the same for state other owners keep in the chat database, in the
// same transaction. It reports whether the settings changed.
func (m *Manager) ReplaceConnection(ctx context.Context, chatID, from, to string, extra func(tx storage.Tx) error) (bool, error) {
	changed, err := m.rewriteSettings(ctx, chatID, func(values map[string]any) (bool, error) {
		before := maps.Clone(values)
		changed := false
		for _, key := range m.ConnectionRefKeys() {
			if effectiveStringSetting(values, key) == from {
				values[key] = to
				changed = true
			}
		}
		if !changed {
			return false, nil
		}
		return true, m.validateConnectionRefSettings(ctx, values, before)
	}, extra)
	if changed {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeSettings})
	}
	return changed, err
}

// rewriteSettings lets edit follow a change made elsewhere in the stored
// settings of a chat; they are written when it reports one. extra runs in the
// same transaction. The caller publishes the change.
func (m *Manager) rewriteSettings(ctx context.Context, chatID string, edit func(values map[string]any) (bool, error), extra func(tx storage.Tx) error) (bool, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return false, err
	}
	defer sess.Release()
	changed := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		row, err := readSettingsRowTx(ctx, tx)
		if err != nil {
			return err
		}
		values, err := decodeSettingsMap(row.dataJSON)
		if err != nil {
			return err
		}
		if changed, err = edit(values); err != nil {
			return err
		}
		if changed {
			data, err := json.Marshal(values)
			if err != nil {
				return apperr.Internal(err)
			}
			if _, err := tx.Exec(ctx,
				`UPDATE chat_settings SET data_json = ?, updated_at = ?, revision = revision + 1 WHERE id = 1`,
				string(data), m.nowMs()); err != nil {
				return err
			}
		}
		if extra != nil {
			return extra(tx)
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return changed, nil
}
