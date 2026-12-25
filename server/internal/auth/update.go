package auth

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"chronicles-decree/server/internal/storage"
)

// EndSessionsOnUpdate signs everyone out when build differs from the build that
// ran before, so no page of the old build keeps working against the new server.
// It runs before the server answers requests. The audit log is the record of the last
// build; the same build again changes nothing. Returns whether sessions ended.
func (m *Manager) EndSessionsOnUpdate(ctx context.Context, build string) (bool, error) {
	nowMs := m.nowMs()
	ended := false
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var raw string
		err := tx.QueryRow(ctx,
			`SELECT detail_json FROM auth_audit WHERE event = ? ORDER BY rowid DESC LIMIT 1`,
			AuditEventServerUpdated).Scan(&raw)
		if err != nil && !errors.Is(err, storage.ErrNoRows) {
			return err
		}
		var last struct {
			Build string `json:"build"`
		}
		if err == nil {
			if err := json.Unmarshal([]byte(raw), &last); err != nil {
				return err
			}
		}
		if last.Build == build {
			return nil
		}
		count, err := revokeAllTx(ctx, tx, nowMs)
		if err != nil {
			return err
		}
		// Unlike other audit rows this one is read back: losing it would end the
		// sessions again at every start.
		if err := m.insertAuditTx(ctx, tx, "", AuditEventServerUpdated,
			map[string]any{"build": build, "sessions_ended": count}); err != nil {
			return err
		}
		ended = true
		return nil
	})
	if err != nil {
		return false, normalizeErr(err)
	}
	return ended, nil
}

// EndRestoredSessions signs everyone out of a system database that comes from a
// backup: it can hold sessions that were ended after the backup was made, and
// pages hold data the restore replaced. The audit row it adds identifies the
// restore for RestoreID.
func EndRestoredSessions(ctx context.Context, db *storage.DB, now time.Time) error {
	return db.Write(ctx, func(tx storage.Tx) error {
		count, err := revokeAllTx(ctx, tx, now.UnixMilli())
		if err != nil {
			return err
		}
		return insertAuditRowTx(ctx, tx, "", AuditEventBackupRestored,
			map[string]any{"sessions_ended": count}, now.UnixMilli())
	})
}

// RestoreID names the last restore applied to this data, "" when there was
// none. Another id than before tells a client that its data was replaced.
func (m *Manager) RestoreID(ctx context.Context) (string, error) {
	var id string
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		err := tx.QueryRow(ctx,
			`SELECT id FROM auth_audit WHERE event = ? ORDER BY rowid DESC LIMIT 1`,
			AuditEventBackupRestored).Scan(&id)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil {
		return "", normalizeErr(err)
	}
	return id, nil
}

func revokeAllTx(ctx context.Context, tx storage.Tx, nowMs int64) (int64, error) {
	res, err := tx.Exec(ctx,
		`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE revoked_at = 0`,
		nowMs, nowMs)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
