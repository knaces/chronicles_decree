package auth

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// mode resolves the effective auth.mode through the injected reader.
func (m *Manager) mode(ctx context.Context) (string, error) {
	if m.modeRead == nil {
		return "", apperr.Internal(errors.New("auth: mode reader is not configured"))
	}
	raw, err := m.modeRead(ctx)
	if err != nil {
		return "", err
	}
	switch raw {
	case ModeSingle, ModeMulti:
		return raw, nil
	default:
		return "", apperr.Internal(fmt.Errorf("auth: invalid mode %q", raw))
	}
}

func loadSingleAccountIDTx(ctx context.Context, tx storage.Tx) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `SELECT single_account_id FROM auth_state WHERE id = 1`).Scan(&id)
	if errors.Is(err, storage.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return id, nil
}

func setSingleAccountIDTx(ctx context.Context, tx storage.Tx, accountID string, nowMs int64) error {
	_, err := tx.Exec(ctx,
		`INSERT OR REPLACE INTO auth_state (id, single_account_id, updated_at) VALUES (1, ?, ?)`,
		accountID, nowMs)
	return err
}

// SingleAccountID returns the designated single-mode administrator id (empty
// in multi mode or before setup).
func (m *Manager) SingleAccountID(ctx context.Context) (string, error) {
	var id string
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		id, err = loadSingleAccountIDTx(ctx, tx)
		return err
	})
	if err != nil {
		return "", normalizeErr(err)
	}
	return id, nil
}

// singleAccountAllowedTx reports whether accountID may authenticate in the
// given resolved mode. Multi allows every active account; single admits only
// the designated single-mode admin.
func singleAccountAllowedTx(ctx context.Context, tx storage.Tx, mode, accountID string) (bool, error) {
	if mode != ModeSingle {
		return true, nil
	}
	singleID, err := loadSingleAccountIDTx(ctx, tx)
	if err != nil {
		return false, err
	}
	return singleID != "" && singleID == accountID, nil
}

// isDesignatedSingleTx reports whether accountID is the current designated
// single-mode admin.
func isDesignatedSingleTx(ctx context.Context, tx storage.Tx, accountID string) (bool, error) {
	singleID, err := loadSingleAccountIDTx(ctx, tx)
	if err != nil {
		return false, err
	}
	return singleID != "" && singleID == accountID, nil
}

// AutoEnter creates a real session family for the designated passwordless
// single-mode admin when the caller is on loopback. It is explicit single-mode
// behavior, never a fallback: non-loopback, multi mode, missing designation,
// passworded admins, and inactive/non-admin accounts return entered=false.
func (m *Manager) AutoEnter(ctx context.Context, ci ClientInfo) (Session, bool, error) {
	if !ci.Loopback {
		return Session{}, false, nil
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return Session{}, false, err
	}
	if mode != ModeSingle {
		return Session{}, false, nil
	}
	deviceID, err := randomHex(randomIDBytes)
	if err != nil {
		return Session{}, false, apperr.Internal(err)
	}
	now := m.now()
	var (
		out     Session
		entered bool
	)
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		singleID, err := loadSingleAccountIDTx(ctx, tx)
		if err != nil {
			return err
		}
		if singleID == "" {
			return nil
		}
		acct, err := loadAccount(ctx, tx, singleID)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if !acct.Active || !acct.IsAdmin || acct.HasPassword {
			return nil
		}
		fam, err := m.createFamilyTx(ctx, tx, acct, ci, deviceID, now)
		if err != nil {
			return err
		}
		out, err = m.buildSession(fam, acct, now)
		if err != nil {
			return err
		}
		detail := map[string]any{"family_id": fam.ID}
		if prefix := ipPrefix(ci.IP); prefix != "" {
			detail["ip_prefix"] = prefix
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventAutoEnter, detail)
		entered = true
		return nil
	})
	if err != nil {
		return Session{}, false, normalizeErr(err)
	}
	return out, entered, nil
}

// ApplyModeSwitchTx validates and applies an auth.mode transition inside the
// system-config patch transaction. The caller must be an active admin (actor
// read from the HTTP edge metadata). Single -> multi runs CanSwitchToMultiTx
// and clears the designation; multi -> single requires singleAccountID naming
// an active-admin account, revokes every other account's session families,
// drops pending invitations for dormant accounts, and records the designation.
func (m *Manager) ApplyModeSwitchTx(ctx context.Context, tx storage.Tx, fromMode, toMode, actorID, singleAccountID string) error {
	switch fromMode {
	case ModeSingle, ModeMulti:
	default:
		return apperr.Validation("invalid current auth mode", "auth.mode")
	}
	switch toMode {
	case ModeSingle, ModeMulti:
	default:
		return apperr.Validation("invalid auth mode", "auth.mode")
	}
	targetID := strings.TrimSpace(singleAccountID)
	if fromMode == toMode {
		if targetID != "" {
			return apperr.Validation("single_account_id only applies when switching from multi to single", "single_account_id")
		}
		return nil
	}
	if (fromMode != ModeMulti || toMode != ModeSingle) && targetID != "" {
		return apperr.Validation("single_account_id only applies when switching from multi to single", "single_account_id")
	}
	if err := requireActiveAdmin(ctx, tx, actorID); err != nil {
		return err
	}
	nowMs := m.nowMs()
	switch {
	case fromMode == ModeSingle && toMode == ModeMulti:
		if err := m.CanSwitchToMultiTx(ctx, tx); err != nil {
			return err
		}
		if err := setSingleAccountIDTx(ctx, tx, "", nowMs); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM auth_dormant`); err != nil {
			return err
		}
		m.auditTx(ctx, tx, actorID, AuditEventAuthModeSwitched, map[string]any{
			"from": ModeSingle,
			"to":   ModeMulti,
		})
		return nil
	default:
		if targetID == "" {
			return apperr.Validation("single_account_id is required when switching to single mode", "single_account_id")
		}
		target, err := loadAccount(ctx, tx, targetID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Conflict("single-mode admin must be an active administrator", nil)
		}
		if err != nil {
			return err
		}
		if !target.Active || !target.IsAdmin {
			return apperr.Conflict("single-mode admin must be an active administrator", nil)
		}
		if err := setSingleAccountIDTx(ctx, tx, target.ID, nowMs); err != nil {
			return err
		}
		// Every other account becomes dormant: sessions are revoked, pending
		// invitations/data stay intact for a later return to multi.
		if _, err := tx.Exec(ctx, `DELETE FROM auth_dormant`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT OR IGNORE INTO auth_dormant (account_id, created_at) SELECT id, ? FROM account WHERE id <> ?`,
			nowMs, target.ID); err != nil {
			return err
		}
		res, err := tx.Exec(ctx,
			`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE revoked_at = 0 AND account_id <> ?`,
			nowMs, nowMs, target.ID)
		if err != nil {
			return err
		}
		revoked, err := res.RowsAffected()
		if err != nil {
			return err
		}
		m.auditTx(ctx, tx, actorID, AuditEventAuthModeSwitched, map[string]any{
			"from":              ModeMulti,
			"to":                ModeSingle,
			"single_account_id": target.ID,
			"sessions_revoked":  revoked,
		})
		return nil
	}
}
