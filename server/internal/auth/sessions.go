package auth

import (
	"context"
	"errors"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// refreshTokenForFamily deterministically re-derives the winning refresh token
// from stored family fields, so grace replay can return the same credential
// without storing token plaintext.
func (m *Manager) refreshTokenForFamily(f familyRow) (string, error) {
	return m.signToken(tokenPayload{
		T:   tokenTypeRefresh,
		Kid: f.SigningKeyID,
		Sub: f.AccountID,
		Fam: f.ID,
		Dev: f.DeviceID,
		Gen: f.Generation,
		Iat: f.IssuedAt,
		Exp: f.ExpiresAt,
	})
}

func (m *Manager) accessTokenForFamily(f familyRow, now time.Time) (string, time.Time, error) {
	expMs := now.Add(m.policy.AccessTTL).UnixMilli()
	tok, err := m.signToken(tokenPayload{
		T:   tokenTypeAccess,
		Kid: f.SigningKeyID,
		Sub: f.AccountID,
		Fam: f.ID,
		Dev: f.DeviceID,
		Gen: f.Generation,
		Iat: now.UnixMilli(),
		Exp: expMs,
	})
	if err != nil {
		return "", time.Time{}, err
	}
	return tok, time.UnixMilli(expMs), nil
}

func (m *Manager) buildSession(f familyRow, acct accountRow, now time.Time) (Session, error) {
	refresh, err := m.refreshTokenForFamily(f)
	if err != nil {
		return Session{}, apperr.Internal(err)
	}
	access, accessExp, err := m.accessTokenForFamily(f, now)
	if err != nil {
		return Session{}, apperr.Internal(err)
	}
	return Session{
		Account:          acct.Account,
		FamilyID:         f.ID,
		AccessToken:      access,
		RefreshToken:     refresh,
		DeviceID:         f.DeviceID,
		AccessExpiresAt:  accessExp,
		RefreshExpiresAt: time.UnixMilli(f.ExpiresAt),
	}, nil
}

// createFamilyTx inserts a new generation-1 family bound to deviceID (must be
// non-empty) and to the current signing key. Refresh hash stores SHA-256 hex.
func (m *Manager) createFamilyTx(ctx context.Context, tx storage.Tx, acct accountRow, ci ClientInfo, deviceID string, now time.Time) (familyRow, error) {
	if deviceID == "" {
		return familyRow{}, errors.New("auth: empty device id")
	}
	famID, err := randomHex(randomIDBytes)
	if err != nil {
		return familyRow{}, err
	}
	nowMs := now.UnixMilli()
	f := familyRow{
		ID:             famID,
		AccountID:      acct.ID,
		DeviceID:       deviceID,
		SigningKeyID:   m.activeSigningKeyID(),
		Generation:     1,
		IssuedAt:       nowMs,
		ExpiresAt:      now.Add(m.policy.RefreshTTL).UnixMilli(),
		GraceUntil:     0,
		StepupAt:       nowMs,
		BoundUserAgent: uaHash(ci.UserAgent),
		BoundIPPrefix:  ipPrefix(ci.IP),
		RevokedAt:      0,
		CreatedAt:      nowMs,
		UpdatedAt:      nowMs,
		Revision:       1,
	}
	refresh, err := m.refreshTokenForFamily(f)
	if err != nil {
		return familyRow{}, err
	}
	f.RefreshHash = sha256Hex(refresh)
	if _, err := tx.Exec(ctx,
		`INSERT INTO session_family (`+familyColumns+`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		f.ID, f.AccountID, f.DeviceID, f.SigningKeyID, f.RefreshHash, f.Generation,
		f.IssuedAt, f.ExpiresAt, f.GraceUntil, f.StepupAt, f.BoundUserAgent, f.BoundIPPrefix,
		f.RevokedAt, f.CreatedAt, f.UpdatedAt, f.Revision); err != nil {
		return familyRow{}, err
	}
	return f, nil
}

// deviceMismatch enforces strict device binding: when the family is bound, the
// token payload device and the caller-supplied device id must both match the
// stored id; a missing caller device id is a mismatch.
func deviceMismatch(f familyRow, tokenDev, callerDev string) bool {
	if f.DeviceID == "" {
		return false
	}
	return tokenDev != f.DeviceID || callerDev == "" || callerDev != f.DeviceID
}

func signalDrift(f familyRow, ci ClientInfo) bool {
	return uaHash(ci.UserAgent) != f.BoundUserAgent || ipPrefix(ci.IP) != f.BoundIPPrefix
}

func revokeFamilyTx(ctx context.Context, tx storage.Tx, f familyRow, nowMs int64) error {
	if f.RevokedAt != 0 {
		return nil
	}
	_, err := tx.Exec(ctx, `UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
		nowMs, nowMs, f.ID)
	return err
}

// Setup creates the first (admin) account and a session. It fails with a
// conflict once any account exists. Single mode makes the password optional
// and designates the created admin in auth_state; multi mode requires a
// password. Loopback enforcement belongs to the edge.
func (m *Manager) Setup(ctx context.Context, username, password string, ci ClientInfo) (Session, error) {
	mode, err := m.mode(ctx)
	if err != nil {
		return Session{}, err
	}
	uname, err := validateUsername(username)
	if err != nil {
		return Session{}, err
	}
	if mode == ModeMulti || password != "" {
		if err := validatePassword(password, m.policy.PasswordMinLength); err != nil {
			return Session{}, err
		}
	}
	var count int64
	if err := m.db.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM account`).Scan(&count)
	}); err != nil {
		return Session{}, normalizeErr(err)
	}
	if count > 0 {
		return Session{}, apperr.Conflict("setup has already been completed", nil)
	}
	passwordHash := ""
	if password != "" {
		passwordHash, err = hashPassword(password, m.policy.PBKDF2Iterations)
		if err != nil {
			return Session{}, apperr.Internal(err)
		}
	}
	accountID, err := randomHex(randomIDBytes)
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
		var existing int64
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM account`).Scan(&existing); err != nil {
			return err
		}
		if existing > 0 {
			return apperr.Conflict("setup has already been completed", nil)
		}
		acct := accountRow{
			Account: Account{
				ID:          accountID,
				Username:    uname,
				IsAdmin:     true,
				Active:      true,
				HasPassword: passwordHash != "",
				CreatedAt:   nowMs,
				UpdatedAt:   nowMs,
				Revision:    1,
			},
			passwordHash: passwordHash,
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO account (id, username, is_admin, active, password_hash, created_at, updated_at, revision) VALUES (?,?,1,1,?,?,?,1)`,
			acct.ID, acct.Username, acct.passwordHash, nowMs, nowMs); err != nil {
			if errors.Is(err, storage.ErrConstraint) {
				return apperr.Conflict("username already exists", nil)
			}
			return err
		}
		designated := ""
		if mode == ModeSingle {
			designated = acct.ID
		}
		if err := setSingleAccountIDTx(ctx, tx, designated, nowMs); err != nil {
			return err
		}
		fam, err := m.createFamilyTx(ctx, tx, acct, ci, deviceID, now)
		if err != nil {
			return err
		}
		session, err = m.buildSession(fam, acct, now)
		if err != nil {
			return err
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventSetup, map[string]any{
			"family_id":    fam.ID,
			"username":     acct.Username,
			"has_password": acct.HasPassword,
			"mode":         mode,
		})
		return nil
	})
	if err != nil {
		return Session{}, normalizeErr(err)
	}
	return session, nil
}

// Login verifies username/password (throttled by account+ip) and returns a new
// session bound to a freshly generated device id.
func (m *Manager) Login(ctx context.Context, username, password string, ci ClientInfo) (Session, error) {
	mode, err := m.mode(ctx)
	if err != nil {
		return Session{}, err
	}
	uname := normalizeUsername(username)
	key := throttleKey(actionLogin, uname, ci.IP)
	if err := m.throttle.Allow(key); err != nil {
		return Session{}, err
	}
	var acct accountRow
	var found bool
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		a, err := loadAccountByUsername(ctx, tx, uname)
		if errors.Is(err, storage.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, a.ID)
		if err != nil {
			return err
		}
		if !allowed {
			return nil
		}
		acct = a
		found = true
		return nil
	})
	if err != nil {
		return Session{}, normalizeErr(err)
	}
	if !found || !acct.Active || !acct.HasPassword {
		m.throttle.RecordFailure(key)
		m.auditLoginFailure(ctx, ci)
		return Session{}, apperr.Unauthorized("invalid username or password")
	}
	if !verifyPassword(acct.passwordHash, password) {
		m.throttle.RecordFailure(key)
		m.auditLoginFailure(ctx, ci)
		return Session{}, apperr.Unauthorized("invalid username or password")
	}
	deviceID, err := randomHex(randomIDBytes)
	if err != nil {
		return Session{}, apperr.Internal(err)
	}
	now := m.now()
	var session Session
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		a, err := loadAccount(ctx, tx, acct.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid username or password")
		}
		if err != nil {
			return err
		}
		if !a.Active || !a.HasPassword || a.passwordHash != acct.passwordHash {
			return apperr.Unauthorized("invalid username or password")
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, a.ID)
		if err != nil {
			return err
		}
		if !allowed {
			return apperr.Unauthorized("invalid username or password")
		}
		fam, err := m.createFamilyTx(ctx, tx, a, ci, deviceID, now)
		if err != nil {
			return err
		}
		session, err = m.buildSession(fam, a, now)
		if err != nil {
			return err
		}
		detail := map[string]any{"family_id": fam.ID}
		if prefix := ipPrefix(ci.IP); prefix != "" {
			detail["ip_prefix"] = prefix
		}
		m.auditTx(ctx, tx, a.ID, AuditEventLogin, detail)
		return nil
	})
	if err != nil {
		return Session{}, normalizeErr(err)
	}
	m.throttle.Reset(key)
	return session, nil
}

// Refresh rotates the session family in one transaction or replays within
// grace. Rules:
//   - current generation + matching stored hash: issue generation+1, slide
//     refresh expiry, set grace_until = now + Grace;
//   - previous generation inside grace with matching user/family/device:
//     return the current winning credentials (refresh token re-derived from
//     stored fields), no state change;
//   - device mismatch/absence, hash mismatch, post-grace or older generation
//     reuse: revoke the family and reject.
func (m *Manager) Refresh(ctx context.Context, refreshToken, deviceID string, ci ClientInfo) (Session, error) {
	mode, err := m.mode(ctx)
	if err != nil {
		return Session{}, err
	}
	p, err := m.parseToken(refreshToken, tokenTypeRefresh, false)
	if err != nil {
		return Session{}, apperr.Unauthorized("invalid or expired refresh token")
	}
	now := m.now()
	nowMs := now.UnixMilli()
	var session Session
	// reject carries a typed rejection decided inside the transaction. The
	// callback returns nil after revoking so the revocation commits; reject is
	// surfaced after the transaction commits.
	var reject error
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		f, err := loadFamily(ctx, tx, p.Fam)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		if f.RevokedAt != 0 {
			return apperr.Unauthorized("session has been revoked")
		}
		if p.Sub != f.AccountID || p.Kid != f.SigningKeyID {
			if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
				return err
			}
			reject = apperr.Unauthorized("invalid session")
			return nil
		}
		if deviceMismatch(f, p.Dev, deviceID) {
			if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
				return err
			}
			reject = apperr.Forbidden("device mismatch")
			return nil
		}
		acct, err := loadAccount(ctx, tx, f.AccountID)
		if errors.Is(err, storage.ErrNoRows) {
			if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
				return err
			}
			reject = apperr.Unauthorized("invalid session")
			return nil
		}
		if err != nil {
			return err
		}
		if !acct.Active {
			if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
				return err
			}
			reject = apperr.Forbidden("account is inactive")
			return nil
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, acct.ID)
		if err != nil {
			return err
		}
		if !allowed {
			if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
				return err
			}
			reject = apperr.Forbidden("account is not available in single mode")
			return nil
		}
		presentedHash := sha256Hex(refreshToken)
		switch {
		case p.Gen == f.Generation && presentedHash == f.RefreshHash:
			// Rotate in the same transaction.
			next := f
			next.Generation = f.Generation + 1
			next.ExpiresAt = now.Add(m.policy.RefreshTTL).UnixMilli()
			if m.policy.Grace > 0 {
				next.GraceUntil = now.Add(m.policy.Grace).UnixMilli()
			} else {
				next.GraceUntil = 0
			}
			next.UpdatedAt = nowMs
			winning, err := m.refreshTokenForFamily(next)
			if err != nil {
				return apperr.Internal(err)
			}
			next.RefreshHash = sha256Hex(winning)
			matched, err := storage.ExecCAS(ctx, tx,
				`UPDATE session_family SET refresh_hash = ?, generation = ?, expires_at = ?, grace_until = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
				next.RefreshHash, next.Generation, next.ExpiresAt, next.GraceUntil, next.UpdatedAt, f.ID, f.Revision)
			if err != nil {
				return err
			}
			if !matched {
				return apperr.Conflict("session was modified concurrently", nil)
			}
			next.Revision = f.Revision + 1
			session, err = m.buildSession(next, acct, now)
			return err
		case p.Gen == f.Generation-1 && f.GraceUntil != 0 && nowMs < f.GraceUntil:
			// Grace replay: same winning refresh credential re-derived.
			session, err = m.buildSession(f, acct, now)
			return err
		default:
			if err := revokeFamilyTx(ctx, tx, f, nowMs); err != nil {
				return err
			}
			reject = apperr.Unauthorized("refresh token is no longer valid")
			return nil
		}
	})
	if err != nil {
		return Session{}, normalizeErr(err)
	}
	if reject != nil {
		return Session{}, reject
	}
	return session, nil
}

// Logout revokes the family referenced by the refresh token. It is idempotent:
// malformed, unknown, already revoked, or expired tokens are a silent no-op.
func (m *Manager) Logout(ctx context.Context, refreshToken string) error {
	p, err := m.parseToken(refreshToken, tokenTypeRefresh, true)
	if err != nil {
		return nil
	}
	nowMs := m.now().UnixMilli()
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		res, err := tx.Exec(ctx,
			`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revoked_at = 0`,
			nowMs, nowMs, p.Fam)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n > 0 {
			m.auditTx(ctx, tx, p.Sub, AuditEventLogout, map[string]any{"family_id": p.Fam})
		}
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	return nil
}

// ResolveSession verifies an access token: signature/expiry, family not
// revoked, account active, and device match on device-bound families. Signal
// drift (UA/IP-prefix) against the family's bound signals is reported via the
// stepUpRequired flag instead of an error, so the step-up route can resolve a
// drifted but valid session and rebind it. Hard credential failures still
// return errors. Device mismatch on live access is forbidden without revoking
// the family (revocation on mismatch happens on refresh).
func (m *Manager) ResolveSession(ctx context.Context, accessToken, deviceID string, ci ClientInfo) (AuthContext, bool, error) {
	mode, err := m.mode(ctx)
	if err != nil {
		return AuthContext{}, false, err
	}
	p, err := m.parseToken(accessToken, tokenTypeAccess, false)
	if err != nil {
		return AuthContext{}, false, apperr.Unauthorized("invalid or expired access token")
	}
	var fam familyRow
	var acct accountRow
	var waivedStepUp bool
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		f, err := loadFamily(ctx, tx, p.Fam)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		if f.RevokedAt != 0 {
			return apperr.Unauthorized("session has been revoked")
		}
		if p.Sub != f.AccountID || p.Kid != f.SigningKeyID {
			return apperr.Unauthorized("invalid session")
		}
		if deviceMismatch(f, p.Dev, deviceID) {
			return apperr.Forbidden("device mismatch")
		}
		a, err := loadAccount(ctx, tx, f.AccountID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		if !a.Active {
			return apperr.Forbidden("account is inactive")
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, a.ID)
		if err != nil {
			return err
		}
		if !allowed {
			return apperr.Forbidden("account is not available in single mode")
		}
		if mode == ModeSingle && !a.HasPassword {
			designated, err := isDesignatedSingleTx(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			waivedStepUp = designated
		}
		fam = f
		acct = a
		return nil
	})
	if err != nil {
		return AuthContext{}, false, normalizeErr(err)
	}
	drift := signalDrift(fam, ci)
	if waivedStepUp {
		// Passwordless single-mode admin sessions cannot password step-up.
		drift = false
	}
	return AuthContext{Account: acct.Account, FamilyID: fam.ID}, drift, nil
}

// Authenticate verifies an access token like ResolveSession and applies the
// step-up gate: signal drift returns apperr.StepUpRequired.
func (m *Manager) Authenticate(ctx context.Context, accessToken, deviceID string, ci ClientInfo) (AuthContext, error) {
	ac, stepUpRequired, err := m.ResolveSession(ctx, accessToken, deviceID, ci)
	if err != nil {
		return AuthContext{}, err
	}
	if stepUpRequired {
		return AuthContext{}, apperr.StepUpRequired("session signals changed; password step-up required")
	}
	return ac, nil
}

// StepUp re-verifies the account password for the caller's family (throttled
// by account+ip), then records stepup_at and rebinds UA and IP-prefix signals
// to the current client.
func (m *Manager) StepUp(ctx context.Context, ac AuthContext, password string, ci ClientInfo) error {
	if ac.Account.ID == "" || ac.FamilyID == "" {
		return apperr.Unauthorized("missing session")
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return err
	}
	var fam familyRow
	var acct accountRow
	var waived bool
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		f, err := loadFamily(ctx, tx, ac.FamilyID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		if f.RevokedAt != 0 || f.AccountID != ac.Account.ID {
			return apperr.Unauthorized("invalid session")
		}
		a, err := loadAccount(ctx, tx, f.AccountID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		if !a.Active {
			return apperr.Forbidden("account is inactive")
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, a.ID)
		if err != nil {
			return err
		}
		if !allowed {
			return apperr.Forbidden("account is not available in single mode")
		}
		if !a.HasPassword {
			designated, err := isDesignatedSingleTx(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			if mode != ModeSingle || !designated {
				return apperr.Unauthorized("account has no password")
			}
			waived = true
		}
		fam = f
		acct = a
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	key := throttleKey(actionStepUp, ac.Account.ID, ci.IP)
	if !waived {
		if err := m.throttle.Allow(key); err != nil {
			return err
		}
		if !verifyPassword(acct.passwordHash, password) {
			m.throttle.RecordFailure(key)
			return apperr.Unauthorized("invalid password")
		}
	}
	nowMs := m.now().UnixMilli()
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE session_family SET stepup_at = ?, bound_user_agent = ?, bound_ip_prefix = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND revoked_at = 0`,
			nowMs, uaHash(ci.UserAgent), ipPrefix(ci.IP), nowMs, fam.ID, fam.Revision)
		if err != nil {
			return err
		}
		if !matched {
			return apperr.Unauthorized("session was revoked or modified")
		}
		detail := map[string]any{"family_id": fam.ID}
		if waived {
			detail["waived"] = true
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventStepUp, detail)
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	if !waived {
		m.throttle.Reset(key)
	}
	return nil
}

// ChangePassword verifies current, then updates the hash and revokes every
// family of the account in one transaction. Throttled by account+ip.
func (m *Manager) ChangePassword(ctx context.Context, ac AuthContext, current, next string, ci ClientInfo) error {
	if ac.Account.ID == "" {
		return apperr.Unauthorized("missing session")
	}
	mode, err := m.mode(ctx)
	if err != nil {
		return err
	}
	key := throttleKey(actionChangePassword, ac.Account.ID, ci.IP)
	if err := m.throttle.Allow(key); err != nil {
		return err
	}
	if err := validatePassword(next, m.policy.PasswordMinLength); err != nil {
		return err
	}
	var acct accountRow
	var initialSet bool
	err = m.db.Read(ctx, func(tx storage.Tx) error {
		a, err := loadAccount(ctx, tx, ac.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.Unauthorized("invalid session")
		}
		if err != nil {
			return err
		}
		allowed, err := singleAccountAllowedTx(ctx, tx, mode, a.ID)
		if err != nil {
			return err
		}
		if !allowed {
			return apperr.Forbidden("account is not available in single mode")
		}
		if !a.HasPassword {
			designated, err := isDesignatedSingleTx(ctx, tx, a.ID)
			if err != nil {
				return err
			}
			if mode != ModeSingle || !designated {
				return apperr.Unauthorized("account has no password")
			}
			initialSet = true
		}
		acct = a
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	if !acct.Active {
		return apperr.Forbidden("account is inactive")
	}
	if !initialSet && !verifyPassword(acct.passwordHash, current) {
		m.throttle.RecordFailure(key)
		return apperr.Unauthorized("current password is incorrect")
	}
	nextHash, err := hashPassword(next, m.policy.PBKDF2Iterations)
	if err != nil {
		return apperr.Internal(err)
	}
	nowMs := m.now().UnixMilli()
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET password_hash = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			nextHash, nowMs, acct.ID, acct.Revision)
		if err != nil {
			return err
		}
		if !matched {
			cur, lerr := loadAccount(ctx, tx, acct.ID)
			if lerr != nil {
				return lerr
			}
			return apperr.Conflict("account was modified concurrently", cur.Account)
		}
		res, err := tx.Exec(ctx,
			`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE account_id = ? AND revoked_at = 0`,
			nowMs, nowMs, acct.ID)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		m.auditTx(ctx, tx, acct.ID, AuditEventPasswordChanged, map[string]any{"families_revoked": n})
		return nil
	})
	if err != nil {
		return normalizeErr(err)
	}
	m.throttle.Reset(key)
	return nil
}
