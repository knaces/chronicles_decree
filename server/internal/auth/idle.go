package auth

import (
	"context"
	"errors"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// Logging out after inactivity. The browser does it on time, because only it
// can clean up after itself; the server ends the session too, for a browser
// that was closed or asleep. Requests are no sign of a person (an open window
// syncs by itself), so windows report activity.

const (
	minIdleLogoutMinutes = 5
	maxIdleLogoutMinutes = 7 * 24 * 60
	// idleSlack covers the time between two reports, so the browser comes first.
	idleSlack = 2 * time.Minute
)

// idleOver reports whether a session outlived its profile's limit. An account
// without a password is signed in again at once, so it has no limit.
func idleOver(f familyRow, acct accountRow, nowMs int64) bool {
	if acct.IdleLogoutMinutes <= 0 || !acct.HasPassword {
		return false
	}
	limit := time.Duration(acct.IdleLogoutMinutes)*time.Minute + idleSlack
	return nowMs-f.ActiveAt > limit.Milliseconds()
}

func (m *Manager) endIdleTx(ctx context.Context, tx storage.Tx, f familyRow, nowMs int64) error {
	if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
		return err
	}
	m.auditLogoutTx(ctx, tx, f.AccountID, f.ID, true)
	return nil
}

func (m *Manager) auditLogoutTx(ctx context.Context, tx storage.Tx, accountID, familyID string, inactive bool) {
	detail := map[string]any{"family_id": familyID}
	if inactive {
		detail["reason"] = "inactive"
	}
	m.auditTx(ctx, tx, accountID, AuditEventLogout, detail)
}

// EndIdleSessions ends every session past its limit and returns how many.
func (m *Manager) EndIdleSessions(ctx context.Context) (int, error) {
	nowMs := m.nowMs()
	accounts, err := m.ListAccounts(ctx)
	if err != nil {
		return 0, err
	}
	limited := false
	for _, a := range accounts {
		limited = limited || a.IdleLogoutMinutes > 0
	}
	if !limited {
		return 0, nil
	}
	ended := 0
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		ended = 0
		for _, a := range accounts {
			acct, err := loadAccount(ctx, tx, a.ID)
			if errors.Is(err, storage.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			families, err := liveFamiliesTx(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			for _, f := range families {
				if !idleOver(f, acct, nowMs) {
					continue
				}
				if err := m.endIdleTx(ctx, tx, f, nowMs); err != nil {
					return err
				}
				ended++
			}
		}
		return nil
	})
	return ended, normalizeErr(err)
}

func liveFamiliesTx(ctx context.Context, tx storage.Tx, accountID string) ([]familyRow, error) {
	rows, err := tx.Query(ctx, `SELECT `+familyColumns+` FROM session_family WHERE account_id = ? AND revoked_at = 0`, accountID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []familyRow
	for rows.Next() {
		f, err := scanFamily(rowsAdapter{rows})
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// NoteActivity records that someone used a window of the caller's session
// idleFor ago. It never moves back, and a session past its limit stays over.
func (m *Manager) NoteActivity(ctx context.Context, ac AuthContext, idleFor time.Duration) error {
	at := m.nowMs() - max(idleFor, 0).Milliseconds()
	return normalizeErr(m.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE session_family SET active_at = ? WHERE id = ? AND active_at < ? AND revoked_at = 0`,
			at, ac.FamilyID, at)
		return err
	}))
}

// SetIdleLogout sets after how many minutes without activity the caller's
// sessions end; 0 turns it off. The time starts now for every session.
func (m *Manager) SetIdleLogout(ctx context.Context, ac AuthContext, minutes int64) (Account, error) {
	if minutes != 0 && (minutes < minIdleLogoutMinutes || minutes > maxIdleLogoutMinutes) {
		return Account{}, apperr.Validation("the time must be 0 (off) or 5 to 10080 minutes", "minutes")
	}
	nowMs := m.nowMs()
	var out Account
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx,
			`UPDATE account SET idle_logout_minutes = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
			minutes, nowMs, ac.Account.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE session_family SET active_at = ? WHERE account_id = ? AND revoked_at = 0`,
			nowMs, ac.Account.ID); err != nil {
			return err
		}
		acct, err := loadAccount(ctx, tx, ac.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		out = acct.Account
		return err
	})
	return out, normalizeErr(err)
}
