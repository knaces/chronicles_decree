package auth

import (
	"context"
	"errors"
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

// CreateAccountParams configures admin account creation. Password is required
// for an active account (Invite false) and empty for an invited account
// (Invite true, creates an inactive passwordless account). ActorPassword
// sets the acting admin's own password in the same transaction when the actor
// has none; it must be empty when the actor already has a password.
type CreateAccountParams struct {
	Username      string
	IsAdmin       bool
	Password      string
	Invite        bool
	ActorPassword string
	// UI is the interface the account starts with.
	UI string
	// MediaLimitBytes is the media limit it starts with; 0 no limit.
	MediaLimitBytes int64
}

// CreateAccount creates an account on behalf of an active admin. Active
// accounts always require a password; invited accounts start inactive and
// passwordless until invitation acceptance. Adding any account row makes the
// installation multi-user, so an acting admin without a password must supply
// actor_password, which is set atomically in the same transaction (revoking
// the actor's other families while preserving the current session family).
// Usernames are trimmed, lowercased, and unique case-insensitively.
func (m *Manager) CreateAccount(ctx context.Context, actor AuthContext, params CreateAccountParams) (Account, error) {
	uname, err := validateUsername(params.Username)
	if err != nil {
		return Account{}, err
	}
	if err := validateMediaLimit(params.MediaLimitBytes); err != nil {
		return Account{}, err
	}
	var newPasswordHash string
	if params.Invite {
		if params.Password != "" {
			return Account{}, apperr.Validation("password is not allowed for an invited account", "password")
		}
	} else {
		if params.Password == "" {
			return Account{}, apperr.Validation("password is required for an active account", "password")
		}
		if err := validatePassword(params.Password, m.policy.PasswordMinLength); err != nil {
			return Account{}, err
		}
		newPasswordHash, err = hashPassword(params.Password, m.policy.PBKDF2Iterations)
		if err != nil {
			return Account{}, apperr.Internal(err)
		}
	}
	id, err := randomHex(randomIDBytes)
	if err != nil {
		return Account{}, apperr.Internal(err)
	}
	nowMs := m.now().UnixMilli()
	var out Account
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if err := requireActiveAdmin(ctx, tx, actor.Account.ID); err != nil {
			return err
		}
		actorAcct, err := loadAccount(ctx, tx, actor.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Forbidden("admin required")
		}
		if err != nil {
			return err
		}
		actorPasswordSet := false
		if actorAcct.HasPassword {
			if params.ActorPassword != "" {
				return apperr.Validation("actor_password must be empty when the acting admin has a password", "actor_password")
			}
		} else {
			if params.ActorPassword == "" {
				return apperr.Validation("actor_password is required because the acting admin has no password", "actor_password")
			}
			if err := validatePasswordField(params.ActorPassword, m.policy.PasswordMinLength, "actor_password"); err != nil {
				return err
			}
			actorHash, err := hashPassword(params.ActorPassword, m.policy.PBKDF2Iterations)
			if err != nil {
				return apperr.Internal(err)
			}
			matched, err := storage.ExecCAS(ctx, tx,
				`UPDATE account SET password_hash = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
				actorHash, nowMs, actorAcct.ID, actorAcct.Revision)
			if err != nil {
				return err
			}
			if !matched {
				cur, lerr := loadAccount(ctx, tx, actorAcct.ID)
				if lerr != nil {
					if errors.Is(lerr, storage.ErrNoRows) {
						return apperr.Forbidden("admin required")
					}
					return lerr
				}
				return apperr.Conflict("account was modified", cur.Account)
			}
			// Preserve the acting admin's current session family when the
			// caller exposes it; revoke the actor's other families only. With
			// no family id no actor families are revoked so the actor stays
			// signed in.
			var revoked int64
			if actor.FamilyID != "" {
				res, err := tx.Exec(ctx,
					`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE account_id = ? AND revoked_at = 0 AND id <> ?`,
					nowMs, nowMs, actorAcct.ID, actor.FamilyID)
				if err != nil {
					return err
				}
				revoked, err = res.RowsAffected()
				if err != nil {
					return err
				}
			}
			m.auditTx(ctx, tx, actorAcct.ID, AuditEventPasswordChanged, map[string]any{
				"source":            "account_created",
				"families_revoked":  revoked,
				"current_family_id": actor.FamilyID,
			})
			actorPasswordSet = true
		}
		active := 1
		if params.Invite {
			active = 0
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO account (id, username, is_admin, active, password_hash, ui, media_limit_bytes, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,?,1)`,
			id, uname, boolInt(params.IsAdmin), active, newPasswordHash, params.UI, params.MediaLimitBytes, nowMs, nowMs); err != nil {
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
			"actor_id":           actor.Account.ID,
			"username":           uname,
			"is_admin":           params.IsAdmin,
			"active":             a.Active,
			"has_password":       a.HasPassword,
			"invite":             params.Invite,
			"actor_password_set": actorPasswordSet,
		})
		return nil
	})
	if err != nil {
		return Account{}, normalizeErr(err)
	}
	return out, nil
}

func validateMediaLimit(bytes int64) error {
	if bytes < 0 {
		return apperr.Validation("the media limit must be 0 (none) or more", "media_limit_bytes")
	}
	return nil
}

// MediaLimit is the most bytes the media of an account may take; 0 no limit.
func (m *Manager) MediaLimit(ctx context.Context, id string) (int64, error) {
	var limit int64
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		err := tx.QueryRow(ctx, `SELECT media_limit_bytes FROM account WHERE id = ?`, id).Scan(&limit)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		return err
	})
	return limit, normalizeErr(err)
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

// checkClearPasswordTx enforces the sole-account guard for clearing a password.
func checkClearPasswordTx(ctx context.Context, tx storage.Tx, target accountRow) error {
	total, err := accountCountTx(ctx, tx)
	if err != nil {
		return err
	}
	if total != 1 {
		return apperr.Conflict("remove all other users before clearing the password", target.Account)
	}
	if !target.HasPassword {
		return apperr.Conflict("account has no password", target.Account)
	}
	return nil
}

// UpdateAccount applies a CAS account patch. The actor must be an active
// admin. The actor cannot change their own is_admin or active flag or delete
// themselves; another active admin must do it. The last active admin cannot
// be demoted or deactivated. clear_password is allowed only when the target
// is the sole account row and is mutually exclusive with password. Password
// reset and deactivation revoke every family of the account; a password reset
// also drops pending invitations. Clearing the password keeps the session.
func (m *Manager) UpdateAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64, patch AccountPatch) (Account, error) {
	if id == "" {
		return Account{}, apperr.NotFound("account not found")
	}
	if patch.ClearPassword && patch.Password != nil {
		return Account{}, apperr.Validation("clear_password is mutually exclusive with password", "clear_password")
	}
	var newUsername string
	if patch.Username != nil {
		u, err := validateUsername(*patch.Username)
		if err != nil {
			return Account{}, err
		}
		newUsername = u
	}
	if patch.MediaLimitBytes != nil {
		if err := validateMediaLimit(*patch.MediaLimitBytes); err != nil {
			return Account{}, err
		}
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
	nowMs := m.now().UnixMilli()
	var out Account
	err := m.db.Write(ctx, func(tx storage.Tx) error {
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
		if target.ID == actor.Account.ID {
			if patch.IsAdmin != nil && *patch.IsAdmin != target.IsAdmin {
				return apperr.Conflict("cannot change your own admin status; another admin must change it", target.Account)
			}
			if patch.Active != nil && *patch.Active != target.Active {
				return apperr.Conflict("cannot change your own active status; another admin must change it", target.Account)
			}
		}
		total, err := accountCountTx(ctx, tx)
		if err != nil {
			return err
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
		if patch.MediaLimitBytes != nil {
			next.MediaLimitBytes = *patch.MediaLimitBytes
		}
		passwordChanged := patch.Password != nil
		if passwordChanged {
			next.passwordHash = newPasswordHash
		}
		passwordCleared := patch.ClearPassword
		if passwordCleared {
			if err := checkClearPasswordTx(ctx, tx, target); err != nil {
				return err
			}
			next.passwordHash = ""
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
		if next.Active && !next.HasPassword && total > 1 {
			return apperr.Conflict("account must have a password before activation", target.Account)
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET username = ?, is_admin = ?, active = ?, password_hash = ?, media_limit_bytes = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			next.Username, boolInt(next.IsAdmin), boolInt(next.Active), next.passwordHash, next.MediaLimitBytes, nowMs, id, expectedRevision)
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
			"actor_id":          actor.Account.ID,
			"username":          next.Username,
			"is_admin":          next.IsAdmin,
			"active":            next.Active,
			"password_changed":  passwordChanged,
			"password_cleared":  passwordCleared,
			"media_limit_bytes": next.MediaLimitBytes,
		})
		if passwordCleared {
			m.auditTx(ctx, tx, target.ID, AuditEventPasswordCleared, map[string]any{
				"actor_id": actor.Account.ID,
			})
		}
		return nil
	})
	if err != nil {
		return Account{}, normalizeErr(err)
	}
	return out, nil
}

// CheckDeleteAccount validates the actor, CAS revision, and last-active-admin
// and self-delete rules without deleting anything. Callers that must remove
// external resources (such as a profile space directory) run it before
// DeleteAccount.
func (m *Manager) CheckDeleteAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64) error {
	if id == "" {
		return apperr.NotFound("account not found")
	}
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		_, err := validateDeleteAccountTx(ctx, tx, actor, id, expectedRevision)
		return err
	})
	return normalizeErr(err)
}

func validateDeleteAccountTx(ctx context.Context, tx storage.Tx, actor AuthContext, id string, expectedRevision int64) (accountRow, error) {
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
	if target.ID == actor.Account.ID {
		return accountRow{}, apperr.Conflict("cannot delete your own account; another admin must delete it", target.Account)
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
// active admin; the actor cannot delete themselves and the last active admin
// cannot be deleted.
func (m *Manager) DeleteAccount(ctx context.Context, actor AuthContext, id string, expectedRevision int64) error {
	if id == "" {
		return apperr.NotFound("account not found")
	}
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		target, err := validateDeleteAccountTx(ctx, tx, actor, id, expectedRevision)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM invitation WHERE account_id = ?`, id); err != nil {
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
			"username": target.Username,
		})
		return nil
	})
	return normalizeErr(err)
}

// CreateInvitation creates a single pending invitation for an inactive
// passwordless account, replacing any prior pending invitation. The acting
// admin must have a password. The raw token is returned once; only its
// SHA-256 hex hash is stored.
func (m *Manager) CreateInvitation(ctx context.Context, actor AuthContext, accountID string) (Invitation, error) {
	raw, err := randomToken()
	if err != nil {
		return Invitation{}, apperr.Internal(err)
	}
	tokenHash := sha256Hex(raw)
	id, err := randomHex(randomIDBytes)
	if err != nil {
		return Invitation{}, apperr.Internal(err)
	}
	now := m.now()
	nowMs := now.UnixMilli()
	expiresAt := now.Add(m.policy.InviteTTL).UnixMilli()
	var out Invitation
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		if err := requireActiveAdmin(ctx, tx, actor.Account.ID); err != nil {
			return err
		}
		actorAcct, err := loadAccount(ctx, tx, actor.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Forbidden("admin required")
		}
		if err != nil {
			return err
		}
		if !actorAcct.HasPassword {
			return apperr.Conflict("acting admin must have a password before creating invitations", nil)
		}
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
		if acct.Active {
			return apperr.Conflict("account must be inactive until invitation acceptance", acct.Account)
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
			"actor_id":      actor.Account.ID,
		})
		return nil
	})
	if err != nil {
		return Invitation{}, normalizeErr(err)
	}
	return out, nil
}

// AcceptInvitation consumes a pending invitation, sets the account password,
// activates the account, and creates a bound session in one transaction.
// Throttled by account+ip (unknown tokens are keyed by token-hash prefix+ip)
// before any PBKDF2 work.
func (m *Manager) AcceptInvitation(ctx context.Context, token, password string, ci ClientInfo) (Session, error) {
	if strings.TrimSpace(token) == "" {
		return Session{}, apperr.Unauthorized("invitation is invalid or expired")
	}
	tokenHash := sha256Hex(token)
	var accountID string
	var found bool
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		inv, err := loadInvitationByHash(ctx, tx, tokenHash)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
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
		return Session{}, apperr.Unauthorized("invitation is invalid or expired")
	}
	if err := validatePassword(password, m.policy.PasswordMinLength); err != nil {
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
		if acct.HasPassword {
			return apperr.Conflict("account already has a password", nil)
		}
		var otherActivePasswordless int64
		if err := tx.QueryRow(ctx,
			`SELECT COUNT(*) FROM account WHERE active = 1 AND password_hash = '' AND id <> ?`,
			acct.ID).Scan(&otherActivePasswordless); err != nil {
			return err
		}
		if otherActivePasswordless > 0 {
			return apperr.Conflict("cannot activate account while another active account has no password", acct.Account)
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET password_hash = ?, active = 1, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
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
		acct.Active = true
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
		return Session{}, normalizeErr(err)
	}
	m.throttle.Reset(key)
	return session, nil
}

// CheckClearFrom refuses to remove the password from outside the home network:
// nobody gets in from there without one, so that device would lock itself out.
func CheckClearFrom(ci ClientInfo) error {
	if ci.EntersWithoutPassword() {
		return nil
	}
	return apperr.Validation("the password can only be removed from the home network, because nobody gets in from elsewhere without one", "password")
}

// ClearPassword clears the caller's password when the caller is the only
// account row. CurrentPassword must match when the account has a password;
// an already-passwordless account is rejected. The current session family is
// kept and the clear is audited as password_cleared.
func (m *Manager) ClearPassword(ctx context.Context, ac AuthContext, currentPassword string, ci ClientInfo) error {
	if ac.Account.ID == "" {
		return apperr.Unauthorized("missing session")
	}
	if err := CheckClearFrom(ci); err != nil {
		return err
	}
	var acct accountRow
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		a, err := loadAccount(ctx, tx, ac.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		if !a.Active {
			return apperr.Forbidden("account is inactive")
		}
		if err := checkClearPasswordTx(ctx, tx, a); err != nil {
			return err
		}
		acct = a
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	key := throttleKey(actionClearPassword, ac.Account.ID, ci.IP)
	if err := m.throttle.Allow(key); err != nil {
		return err
	}
	if !verifyPassword(acct.passwordHash, currentPassword) {
		return apperr.Unauthorized("current password is incorrect")
	}
	nowMs := m.nowMs()
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		// An account may have been added while the password was verified.
		if err := checkClearPasswordTx(ctx, tx, acct); err != nil {
			return err
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET password_hash = '', updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			nowMs, acct.ID, acct.Revision)
		if err != nil {
			return err
		}
		if !matched {
			cur, lerr := loadAccount(ctx, tx, acct.ID)
			if lerr != nil {
				if errors.Is(lerr, storage.ErrNoRows) {
					return apperr.Unauthorized("invalid session")
				}
				return lerr
			}
			return apperr.Conflict("account was modified concurrently", cur.Account)
		}
		detail := map[string]any{"self": true}
		if ac.FamilyID != "" {
			detail["family_id"] = ac.FamilyID
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventPasswordCleared, detail)
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	m.throttle.Reset(key)
	return nil
}
