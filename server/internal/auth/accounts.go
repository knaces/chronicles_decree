package auth

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// HasAccounts reports whether any account exists (setup gate).
func (m *Manager) HasAccounts(ctx context.Context) (bool, error) {
	var count int64
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM account`).Scan(&count)
	})
	if err != nil {
		return false, normalizeErr(err)
	}
	return count > 0, nil
}

// ListAccounts returns all accounts ordered by creation time then id.
func (m *Manager) ListAccounts(ctx context.Context) ([]Account, error) {
	out := make([]Account, 0)
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT `+accountColumns+` FROM account ORDER BY created_at ASC, id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			a, err := scanAccount(rowsAdapter{rows: rows})
			if err != nil {
				return err
			}
			out = append(out, a.Account)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, normalizeErr(err)
	}
	return out, nil
}

// CreateAccount creates an active passwordless account (invitation pending).
// Usernames are trimmed, lowercased, and unique case-insensitively.
func (m *Manager) CreateAccount(ctx context.Context, username string, isAdmin bool) (Account, error) {
	uname, err := validateUsername(username)
	if err != nil {
		return Account{}, err
	}
	id, err := randomHex(randomIDBytes)
	if err != nil {
		return Account{}, apperr.Internal(err)
	}
	nowMs := m.now().UnixMilli()
	var out Account
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx,
			`INSERT INTO account (id, username, is_admin, active, password_hash, created_at, updated_at, revision) VALUES (?,?,?,1,'',?,?,1)`,
			id, uname, boolInt(isAdmin), nowMs, nowMs); err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				return apperr.Conflict("username already exists", nil)
			}
			return err
		}
		a, err := loadAccount(ctx, tx, id)
		if err != nil {
			return err
		}
		out = a.Account
		m.auditTx(ctx, tx, id, AuditEventAccountCreated, map[string]any{
			"username": uname,
			"is_admin": isAdmin,
		})
		return nil
	})
	if err != nil {
		return Account{}, normalizeErr(err)
	}
	return out, nil
}

// requireActiveAdmin verifies the actor is a currently active admin.
func requireActiveAdmin(ctx context.Context, tx storage.Tx, actorID string) error {
	if actorID == "" {
		return apperr.Forbidden("admin required")
	}
	a, err := loadAccount(ctx, tx, actorID)
	if errors.Is(err, storage.ErrNoRows) {
		return apperr.Forbidden("admin required")
	}
	if err != nil {
		return err
	}
	if !a.Active || !a.IsAdmin {
		return apperr.Forbidden("admin required")
	}
	return nil
}

// hasAnotherActiveAdmin reports whether an active admin other than id exists.
func hasAnotherActiveAdmin(ctx context.Context, tx storage.Tx, id string) (bool, error) {
	var count int64
	if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM account WHERE active = 1 AND is_admin = 1 AND id <> ?`, id).Scan(&count); err != nil {
		return false, err
	}
	return count > 0, nil
}

// UpdateAccount applies a CAS account patch. The actor must be an active
// admin. Password reset and deactivation revoke every family of the account;
// a password reset also drops pending invitations. The last active admin
// cannot be demoted or deactivated.
func (m *Manager) UpdateAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64, patch AccountPatch) (Account, error) {
	if id == "" {
		return Account{}, apperr.NotFound("account not found")
	}
	var newUsername string
	if patch.Username != nil {
		u, err := validateUsername(*patch.Username)
		if err != nil {
			return Account{}, err
		}
		newUsername = u
	}
	var newPasswordHash string
	if patch.Password != nil {
		if err := validatePassword(*patch.Password, m.policy.PasswordMinLength); err != nil {
			return Account{}, err
		}
		h, err := hashPassword(*patch.Password, m.policy.PBKDF2Iterations)
		if err != nil {
			return Account{}, apperr.Internal(err)
		}
		newPasswordHash = h
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return Account{}, err
	}
	nowMs := m.now().UnixMilli()
	var out Account
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if err := requireActiveAdmin(ctx, tx, actor.Account.ID); err != nil {
			return err
		}
		target, err := loadAccount(ctx, tx, id)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("account not found")
		}
		if err != nil {
			return err
		}
		if target.Revision != expectedRevision {
			return apperr.Conflict("account was modified", target.Account)
		}
		if mode == ModeSingle {
			designated, err := isDesignatedSingleTx(ctx, tx, target.ID)
			if err != nil {
				return err
			}
			if designated && patch.IsAdmin != nil && !*patch.IsAdmin {
				return apperr.Conflict("cannot demote the single-mode admin", target.Account)
			}
			if designated && patch.Active != nil && !*patch.Active {
				return apperr.Conflict("cannot deactivate the single-mode admin", target.Account)
			}
		}
		next := target
		if patch.Username != nil {
			next.Username = newUsername
		}
		if patch.IsAdmin != nil {
			next.IsAdmin = *patch.IsAdmin
		}
		if patch.Active != nil {
			next.Active = *patch.Active
		}
		passwordChanged := patch.Password != nil
		if passwordChanged {
			next.passwordHash = newPasswordHash
		}
		next.HasPassword = next.passwordHash != ""
		if target.Active && target.IsAdmin && (!next.IsAdmin || !next.Active) {
			another, err := hasAnotherActiveAdmin(ctx, tx, target.ID)
			if err != nil {
				return err
			}
			if !another {
				return apperr.Conflict("cannot remove the last active admin", target.Account)
			}
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET username = ?, is_admin = ?, active = ?, password_hash = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			next.Username, boolInt(next.IsAdmin), boolInt(next.Active), next.passwordHash, nowMs, id, expectedRevision)
		if err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				return apperr.Conflict("username already exists", nil)
			}
			return err
		}
		if !matched {
			cur, lerr := loadAccount(ctx, tx, id)
			if lerr != nil {
				if errors.Is(lerr, storage.ErrNoRows) {
					return apperr.Conflict("account was deleted", nil)
				}
				return lerr
			}
			return apperr.Conflict("account was modified", cur.Account)
		}
		if passwordChanged || (target.Active && !next.Active) {
			if _, err := tx.Exec(ctx,
				`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE account_id = ? AND revoked_at = 0`,
				nowMs, nowMs, id); err != nil {
				return err
			}
		}
		if passwordChanged {
			if _, err := tx.Exec(ctx, `DELETE FROM invitation WHERE account_id = ? AND accepted_at = 0`, id); err != nil {
				return err
			}
		}
		next.UpdatedAt = nowMs
		next.Revision = target.Revision + 1
		out = next.Account
		m.auditTx(ctx, tx, target.ID, AuditEventAccountUpdated, map[string]any{
			"actor_id":         actor.Account.ID,
			"username":         next.Username,
			"is_admin":         next.IsAdmin,
			"active":           next.Active,
			"password_changed": passwordChanged,
		})
		return nil
	})
	if err != nil {
		return Account{}, normalizeErr(err)
	}
	return out, nil
}

// CheckDeleteAccount validates the actor, CAS revision, and last-active-admin
// rules without deleting anything. Callers that must remove external
// resources (such as a profile space directory) run it before DeleteAccount.
func (m *Manager) CheckDeleteAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64) error {
	if id == "" {
		return apperr.NotFound("account not found")
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return err
	}
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		_, err := validateDeleteAccountTx(ctx, tx, actor, id, expectedRevision, mode)
		return err
	})
	return normalizeErr(err)
}

func validateDeleteAccountTx(ctx context.Context, tx storage.Tx, actor AuthContext, id string, expectedRevision int64, mode string) (accountRow, error) {
	if err := requireActiveAdmin(ctx, tx, actor.Account.ID); err != nil {
		return accountRow{}, err
	}
	target, err := loadAccount(ctx, tx, id)
	if errors.Is(err, storage.ErrNoRows) {
		return accountRow{}, apperr.NotFound("account not found")
	}
	if err != nil {
		return accountRow{}, err
	}
	if target.Revision != expectedRevision {
		return accountRow{}, apperr.Conflict("account was modified", target.Account)
	}
	if mode == ModeSingle {
		designated, err := isDesignatedSingleTx(ctx, tx, target.ID)
		if err != nil {
			return accountRow{}, err
		}
		if designated {
			return accountRow{}, apperr.Conflict("cannot delete the single-mode admin", target.Account)
		}
	}
	if target.Active && target.IsAdmin {
		another, err := hasAnotherActiveAdmin(ctx, tx, target.ID)
		if err != nil {
			return accountRow{}, err
		}
		if !another {
			return accountRow{}, apperr.Conflict("cannot delete the last active admin", target.Account)
		}
	}
	return target, nil
}

// DeleteAccount deletes an account with CAS, cascading invitations and
// session families explicitly in the same transaction. The actor must be an
// active admin and the last active admin cannot be deleted.
func (m *Manager) DeleteAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64) error {
	if id == "" {
		return apperr.NotFound("account not found")
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return err
	}
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if _, err := validateDeleteAccountTx(ctx, tx, actor, id, expectedRevision, mode); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM invitation WHERE account_id = ?`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM auth_dormant WHERE account_id = ?`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM session_family WHERE account_id = ?`, id); err != nil {
			return err
		}
		matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM account WHERE id = ? AND revision = ?`, id, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			cur, lerr := loadAccount(ctx, tx, id)
			if lerr != nil {
				if errors.Is(lerr, storage.ErrNoRows) {
					return apperr.Conflict("account was deleted", nil)
				}
				return lerr
			}
			return apperr.Conflict("account was modified", cur.Account)
		}
		m.auditTx(ctx, tx, id, AuditEventAccountDeleted, map[string]any{
			"actor_id": actor.Account.ID,
		})
		return nil
	})
	return normalizeErr(err)
}

// CreateInvitation creates a single pending invitation for a passwordless
// account, replacing any prior pending invitation. The raw token is returned
// once; only its SHA-256 hex hash is stored.
func (m *Manager) CreateInvitation(ctx context.Context, accountID string) (Invitation, error) {
	raw, err := randomToken()
	if err != nil {
		return Invitation{}, apperr.Internal(err)
	}
	tokenHash := sha256Hex(raw)
	id, err := randomHex(randomIDBytes)
	if err != nil {
		return Invitation{}, apperr.Internal(err)
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return Invitation{}, err
	}
	now := m.now()
	nowMs := now.UnixMilli()
	expiresAt := now.Add(m.policy.InviteTTL).UnixMilli()
	var out Invitation
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		acct, err := loadAccount(ctx, tx, accountID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("account not found")
		}
		if err != nil {
			return err
		}
		if acct.HasPassword {
			return apperr.Conflict("account already has a password", nil)
		}
		if mode == ModeSingle {
			designated, err := isDesignatedSingleTx(ctx, tx, acct.ID)
			if err != nil {
				return err
			}
			if !designated {
				return apperr.Forbidden("invitations are limited to the single-mode admin in single mode")
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM invitation WHERE account_id = ? AND accepted_at = 0`, accountID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO invitation (id, account_id, token_hash, expires_at, accepted_at, created_at, updated_at, revision) VALUES (?,?,?,?,0,?,?,1)`,
			id, accountID, tokenHash, expiresAt, nowMs, nowMs); err != nil {
			return err
		}
		out = Invitation{ID: id, AccountID: accountID, Token: raw, ExpiresAt: expiresAt}
		m.auditTx(ctx, tx, accountID, AuditEventInvitationCreated, map[string]any{
			"invitation_id": id,
		})
		return nil
	})
	if err != nil {
		return Invitation{}, normalizeErr(err)
	}
	return out, nil
}

// AcceptInvitation consumes a pending invitation, sets the account password,
// and creates a bound session in one transaction. Throttled by account+ip
// (unknown tokens are keyed by token-hash prefix+ip) before any PBKDF2 work.
func (m *Manager) AcceptInvitation(ctx context.Context, token, password string, ci ClientInfo) (Session, error) {
	if strings.TrimSpace(token) == "" {
		return Session{}, apperr.Unauthorized("invitation is invalid or expired")
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return Session{}, err
	}
	tokenHash := sha256Hex(token)
	var accountID string
	var found bool
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		inv, err := loadInvitationByHash(ctx, tx, tokenHash)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, inv.AccountID)
		if err != nil {
			return err
		}
		if !allowed {
			return apperr.Forbidden("account is not available in single mode")
		}
		accountID = inv.AccountID
		found = true
		return nil
	})
	if err != nil {
		return Session{}, normalizeErr(err)
	}
	var key string
	if found {
		key = throttleKey(actionAcceptInvitation, accountID, ci.IP)
	} else {
		key = throttleKey(actionAcceptInvitation, "token:"+tokenHash[:16], ci.IP)
	}
	if err := m.throttle.Allow(key); err != nil {
		return Session{}, err
	}
	if !found {
		m.throttle.RecordFailure(key)
		return Session{}, apperr.Unauthorized("invitation is invalid or expired")
	}
	if err := validatePassword(password, m.policy.PasswordMinLength); err != nil {
		m.throttle.RecordFailure(key)
		return Session{}, err
	}
	passwordHash, err := hashPassword(password, m.policy.PBKDF2Iterations)
	if err != nil {
		return Session{}, apperr.Internal(err)
	}
	deviceID, err := randomHex(randomIDBytes)
	if err != nil {
		return Session{}, apperr.Internal(err)
	}
	now := m.now()
	nowMs := now.UnixMilli()
	var session Session
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		inv, err := loadInvitationByHash(ctx, tx, tokenHash)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invitation is invalid or expired")
		}
		if err != nil {
			return err
		}
		if inv.AcceptedAt != 0 {
			return apperr.Unauthorized("invitation has already been used")
		}
		if nowMs >= inv.ExpiresAt {
			return apperr.Unauthorized("invitation has expired")
		}
		acct, err := loadAccount(ctx, tx, inv.AccountID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invitation is invalid or expired")
		}
		if err != nil {
			return err
		}
		if !acct.Active {
			return apperr.Forbidden("account is inactive")
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, acct.ID)
		if err != nil {
			return err
		}
		if !allowed {
			return apperr.Forbidden("account is not available in single mode")
		}
		if acct.HasPassword {
			return apperr.Conflict("account already has a password", nil)
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET password_hash = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			passwordHash, nowMs, acct.ID, acct.Revision)
		if err != nil {
			return err
		}
		if !matched {
			return apperr.Conflict("account was modified", acct.Account)
		}
		matched, err = storage.ExecCAS(ctx, tx,
			`UPDATE invitation SET accepted_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND accepted_at = 0`,
			nowMs, nowMs, inv.ID, inv.Revision)
		if err != nil {
			return err
		}
		if !matched {
			return apperr.Unauthorized("invitation has already been used")
		}
		acct.passwordHash = passwordHash
		acct.HasPassword = true
		acct.UpdatedAt = nowMs
		acct.Revision++
		fam, err := m.createFamilyTx(ctx, tx, acct, ci, deviceID, now)
		if err != nil {
			return err
		}
		session, err = m.buildSession(fam, acct, now)
		if err != nil {
			return err
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventInvitationAccepted, map[string]any{
			"family_id": fam.ID,
		})
		return nil
	})
	if err != nil {
		m.throttle.RecordFailure(key)
		return Session{}, normalizeErr(err)
	}
	m.throttle.Reset(key)
	return session, nil
}

// CanSwitchToMulti requires every active account to have a password and no
// pending invitation for an active account.
func (m *Manager) CanSwitchToMulti(ctx context.Context) error {
	var err error
	readErr := m.db.Read(ctx, func(tx storage.Tx) error {
		err = m.CanSwitchToMultiTx(ctx, tx)
		return err
	})
	if readErr != nil {
		return normalizeErr(readErr)
	}
	return normalizeErr(err)
}

// CanSwitchToMultiTx is the transaction-scoped switch check used by system
// config patch validators so the check and the mode write are atomic.
func (m *Manager) CanSwitchToMultiTx(ctx context.Context, tx storage.Tx) error {
	nowMs := m.now().UnixMilli()
	// Accounts dormant from a previous multi -> single switch do not block the
	// return to multi; they were a valid multi state before being dormant.
	var passwordless, pending int64
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM account WHERE active = 1 AND password_hash = '' AND id NOT IN (SELECT account_id FROM auth_dormant)`,
	).Scan(&passwordless); err != nil {
		return err
	}
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM invitation i JOIN account a ON a.id = i.account_id WHERE i.accepted_at = 0 AND i.expires_at > ? AND a.active = 1 AND i.account_id NOT IN (SELECT account_id FROM auth_dormant)`,
		nowMs).Scan(&pending); err != nil {
		return err
	}
	if passwordless == 0 && pending == 0 {
		return nil
	}
	return apperr.Conflict(fmt.Sprintf("cannot switch to multi mode: %d active account(s) have no password and %d pending invitation(s) remain", passwordless, pending), nil)
}
