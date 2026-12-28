package auth

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// AccountActivity is what the sessions and the audit log say about an account.
type AccountActivity struct {
	// LastActiveAt is the last sign-in or session renewal, 0 when none is on
	// record. An open window renews its session about every access token lifetime.
	LastActiveAt int64
	// Devices counts the sessions that are signed in.
	Devices int
}

// AccountActivity returns the activity of every account that has any.
func (m *Manager) AccountActivity(ctx context.Context) (map[string]AccountActivity, error) {
	out := map[string]AccountActivity{}
	// A renewal moves the end of a session to one lifetime from then, and
	// revoking leaves that end alone.
	lifetime := m.policy.RefreshTTL.Milliseconds()
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT account_id, MAX(at), SUM(live) FROM (
				SELECT account_id, expires_at - ? AS at, revoked_at = 0 AND expires_at > ? AS live FROM session_family
				UNION ALL
				SELECT account_id, created_at, 0 FROM auth_audit
				WHERE account_id <> '' AND event IN (?, ?, ?, ?)
			) GROUP BY account_id`, lifetime, m.nowMs(),
			AuditEventLogin, AuditEventAutoEnter, AuditEventSetup, AuditEventInvitationAccepted)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			var a AccountActivity
			if err := rows.Scan(&id, &a.LastActiveAt, &a.Devices); err != nil {
				return err
			}
			out[id] = a
		}
		return rows.Err()
	})
	return out, normalizeErr(err)
}

// SignOutAccount revokes every session of an account, except the one the
// acting admin is using. It returns the count revoked and records
// sessions_revoked on the account.
func (m *Manager) SignOutAccount(ctx context.Context, actor AuthContext, id string) (int64, error) {
	nowMs := m.nowMs()
	var revoked int64
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		if err := requireActiveAdmin(ctx, tx, actor.Account.ID); err != nil {
			return err
		}
		if _, err := loadAccount(ctx, tx, id); err != nil {
			if errors.Is(err, storage.ErrNoRows) {
				return apperr.NotFound("account not found")
			}
			return err
		}
		res, err := tx.Exec(ctx,
			`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE account_id = ? AND revoked_at = 0 AND id <> ?`,
			nowMs, nowMs, id, actor.FamilyID)
		if err != nil {
			return err
		}
		if revoked, err = res.RowsAffected(); err != nil {
			return err
		}
		m.auditTx(ctx, tx, id, AuditEventSessionsRevoked, map[string]any{
			"actor_id": actor.Account.ID,
			"count":    revoked,
			"reason":   "admin_sign_out",
		})
		return nil
	})
	return revoked, normalizeErr(err)
}

// LiveSessions returns the ids of all sessions that may still be used.
func (m *Manager) LiveSessions(ctx context.Context) (map[string]bool, error) {
	out := map[string]bool{}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT f.id FROM session_family f JOIN account a ON a.id = f.account_id
			WHERE f.revoked_at = 0 AND a.active = 1`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			out[id] = true
		}
		return rows.Err()
	})
	return out, normalizeErr(err)
}
