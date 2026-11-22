// Authentication sessions and tokens (App_Core.db).
//
// A session is one login family (one browser/device). Each family owns access
// and refresh token rows; only token hashes are stored. Access tokens are
// short-lived and opaque. Refresh tokens rotate on every use and the prior
// hash is kept as used, so presenting it again is either a small grace replay
// (parallel requests after the same expiry) or reuse, which revokes the whole
// family.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

const (
	// AuthTokenAccess and AuthTokenRefresh are the auth_token kinds.
	AuthTokenAccess  = "access"
	AuthTokenRefresh = "refresh"
)

// ErrTokenReuse reports a refresh token presented after its rotation grace
// window: the session family has been revoked.
var ErrTokenReuse = errors.New("storage: refresh token reuse")

// AuthSessionRecord is one login family.
type AuthSessionRecord struct {
	ID               string
	UserID           int64
	CreatedAt        int64
	LastSeenAt       int64
	RefreshExpiresAt int64
	Generation       int64
	DeviceHash       string
	UAHash           string
	IPPrefix         string
	Risk             string
}

// AuthTokenRecord is one issued access or refresh token (hash only).
type AuthTokenRecord struct {
	TokenHash  string
	SessionID  string
	Kind       string
	Generation int64
	CreatedAt  int64
	ExpiresAt  int64
	UsedAt     int64
}

// RefreshConsume is the result of consuming one refresh token.
type RefreshConsume struct {
	Session AuthSessionRecord
	Token   AuthTokenRecord
	// Grace reports a replay inside the rotation grace window: the caller
	// should mint a new access token but keep the current refresh token.
	Grace bool
}

// CreateAuthSession inserts a new login family with its first access and
// refresh tokens.
func (s *SystemStore) CreateAuthSession(ctx context.Context, session AuthSessionRecord, accessHash string, accessExpires int64, refreshHash string, refreshExpires int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: create auth session begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO auth_session
		 (id, user_id, created_at, last_seen_at, refresh_expires_at, generation, device_hash, ua_hash, ip_prefix, risk)
		 VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
		session.ID, session.UserID, session.CreatedAt, session.LastSeenAt,
		refreshExpires, session.DeviceHash, session.UAHash, session.IPPrefix, session.Risk); err != nil {
		return fmt.Errorf("storage: create auth session: %w", err)
	}
	if err := insertAuthTokenTx(ctx, tx, accessHash, session.ID, AuthTokenAccess, 0,
		session.CreatedAt, accessExpires); err != nil {
		return err
	}
	if err := insertAuthTokenTx(ctx, tx, refreshHash, session.ID, AuthTokenRefresh, 0,
		session.CreatedAt, refreshExpires); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: create auth session commit: %w", err)
	}
	return nil
}

// AuthSessionForAccess resolves a live access token to its session family.
// Expired access tokens and expired families are not returned.
func (s *SystemStore) AuthSessionForAccess(ctx context.Context, accessHash string, now int64) (AuthSessionRecord, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.refresh_expires_at,
		        s.generation, s.device_hash, s.ua_hash, s.ip_prefix, s.risk
		 FROM auth_session s
		 JOIN auth_token t ON t.session_id = s.id
		 WHERE t.token_hash = ? AND t.kind = ? AND t.expires_at > ?
		   AND s.refresh_expires_at > ?`,
		accessHash, AuthTokenAccess, now, now)
	rec, err := scanAuthSession(row)
	if errors.Is(err, sql.ErrNoRows) {
		return AuthSessionRecord{}, fmt.Errorf("storage: auth session: %w", ErrNotFound)
	}
	if err != nil {
		return AuthSessionRecord{}, fmt.Errorf("storage: auth session by token: %w", err)
	}
	return rec, nil
}

// GetAuthSession returns one family by id.
func (s *SystemStore) GetAuthSession(ctx context.Context, id string) (AuthSessionRecord, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT id, user_id, created_at, last_seen_at, refresh_expires_at,
		        generation, device_hash, ua_hash, ip_prefix, risk
		 FROM auth_session WHERE id = ?`, id)
	rec, err := scanAuthSession(row)
	if errors.Is(err, sql.ErrNoRows) {
		return AuthSessionRecord{}, fmt.Errorf("storage: auth session: %w", ErrNotFound)
	}
	if err != nil {
		return AuthSessionRecord{}, fmt.Errorf("storage: get auth session: %w", err)
	}
	return rec, nil
}

// SessionIDForToken returns the family owning a token hash (any kind/state).
func (s *SystemStore) SessionIDForToken(ctx context.Context, tokenHash string) (string, error) {
	var id string
	err := s.db.QueryRowContext(ctx,
		`SELECT session_id FROM auth_token WHERE token_hash = ?`, tokenHash).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("storage: auth token: %w", ErrNotFound)
	}
	if err != nil {
		return "", fmt.Errorf("storage: auth token session: %w", err)
	}
	return id, nil
}

// ConsumeRefreshToken marks one refresh token used and reports whether this was
// a first use or a replay inside graceSeconds. A replay after the window is
// reuse: the session family is revoked and ErrTokenReuse is returned.
func (s *SystemStore) ConsumeRefreshToken(ctx context.Context, tokenHash string, now, graceSeconds int64) (RefreshConsume, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return RefreshConsume{}, fmt.Errorf("storage: consume refresh begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	row := tx.QueryRowContext(ctx,
		`SELECT t.token_hash, t.session_id, t.kind, t.generation, t.created_at,
		        t.expires_at, t.used_at,
		        s.id, s.user_id, s.created_at, s.last_seen_at, s.refresh_expires_at,
		        s.generation, s.device_hash, s.ua_hash, s.ip_prefix, s.risk
		 FROM auth_token t
		 JOIN auth_session s ON s.id = t.session_id
		 WHERE t.token_hash = ?`, tokenHash)
	out, err := scanRefreshConsume(row)
	if errors.Is(err, sql.ErrNoRows) {
		return RefreshConsume{}, fmt.Errorf("storage: auth token: %w", ErrNotFound)
	}
	if err != nil {
		return RefreshConsume{}, fmt.Errorf("storage: consume refresh lookup: %w", err)
	}
	if out.Token.Kind != AuthTokenRefresh {
		return RefreshConsume{}, fmt.Errorf("storage: auth token: %w", ErrNotFound)
	}
	if out.Session.RefreshExpiresAt <= now {
		_ = deleteAuthSessionTx(ctx, tx, out.Session.ID)
		return RefreshConsume{}, fmt.Errorf("storage: auth session: %w", ErrNotFound)
	}
	switch {
	case out.Token.UsedAt == 0:
		if _, err := tx.ExecContext(ctx,
			`UPDATE auth_token SET used_at = ? WHERE token_hash = ?`, now, tokenHash); err != nil {
			return RefreshConsume{}, fmt.Errorf("storage: consume refresh: %w", err)
		}
	case now-out.Token.UsedAt <= graceSeconds:
		out.Grace = true
	default:
		if err := deleteAuthSessionTx(ctx, tx, out.Session.ID); err != nil {
			return RefreshConsume{}, err
		}
		if err := tx.Commit(); err != nil {
			return RefreshConsume{}, fmt.Errorf("storage: revoke reused session: %w", err)
		}
		return RefreshConsume{}, ErrTokenReuse
	}
	if err := tx.Commit(); err != nil {
		return RefreshConsume{}, fmt.Errorf("storage: consume refresh commit: %w", err)
	}
	return out, nil
}

// CreateAuthAccessToken adds an access token to the family's current
// generation and touches the session (the rotation grace path).
func (s *SystemStore) CreateAuthAccessToken(ctx context.Context, sessionID, accessHash string, accessExpires, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: create access begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	var generation int64
	if err := tx.QueryRowContext(ctx,
		`SELECT generation FROM auth_session WHERE id = ?`, sessionID).Scan(&generation); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("storage: auth session: %w", ErrNotFound)
		}
		return fmt.Errorf("storage: create access generation: %w", err)
	}
	if err := insertAuthTokenTx(ctx, tx, accessHash, sessionID, AuthTokenAccess, generation, now, accessExpires); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx,
		`UPDATE auth_session SET last_seen_at = ? WHERE id = ?`, now, sessionID); err != nil {
		return fmt.Errorf("storage: create access touch: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: create access commit: %w", err)
	}
	return nil
}

// RotateAuthSession increments the family generation, stores the new token
// pair, slides the refresh expiry, and touches activity.
func (s *SystemStore) RotateAuthSession(ctx context.Context, sessionID string, accessHash string, accessExpires int64, refreshHash string, refreshExpires, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: rotate session begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	res, err := tx.ExecContext(ctx,
		`UPDATE auth_session
		 SET generation = generation + 1, last_seen_at = ?, refresh_expires_at = ?
		 WHERE id = ?`, now, refreshExpires, sessionID)
	if err != nil {
		return fmt.Errorf("storage: rotate session: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("storage: auth session: %w", ErrNotFound)
	}
	var generation int64
	if err := tx.QueryRowContext(ctx,
		`SELECT generation FROM auth_session WHERE id = ?`, sessionID).Scan(&generation); err != nil {
		return fmt.Errorf("storage: rotate session generation: %w", err)
	}
	if err := insertAuthTokenTx(ctx, tx, accessHash, sessionID, AuthTokenAccess, generation, now, accessExpires); err != nil {
		return err
	}
	if err := insertAuthTokenTx(ctx, tx, refreshHash, sessionID, AuthTokenRefresh, generation, now, refreshExpires); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: rotate session commit: %w", err)
	}
	return nil
}

// AttestAuthSession records the request's risk verdict and signals.
func (s *SystemStore) AttestAuthSession(ctx context.Context, id, uaHash, ipPrefix, risk string) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE auth_session SET ua_hash = ?, ip_prefix = ?, risk = ? WHERE id = ?`,
		uaHash, ipPrefix, risk, id)
	return err
}

// BindAuthSessionDevice stores the device hash on a family that has none yet
// (a migrated session, or a caller without a device cookie at login).
func (s *SystemStore) BindAuthSessionDevice(ctx context.Context, id, deviceHash string) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE auth_session SET device_hash = ? WHERE id = ? AND device_hash = ''`,
		deviceHash, id)
	return err
}

// TouchAuthSession slides last_seen_at without a full token rotation.
func (s *SystemStore) TouchAuthSession(ctx context.Context, id string, now int64) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE auth_session SET last_seen_at = ? WHERE id = ?`, now, id)
	return err
}

// RebindAuthSession clears the step-up flag and adopts the verified request's
// device/UA/IP as the new comparison baseline.
func (s *SystemStore) RebindAuthSession(ctx context.Context, id, deviceHash, uaHash, ipPrefix string) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE auth_session
		 SET device_hash = ?, ua_hash = ?, ip_prefix = ?, risk = ''
		 WHERE id = ?`, deviceHash, uaHash, ipPrefix, id)
	return err
}

// DeleteAuthSession removes one family and its tokens.
func (s *SystemStore) DeleteAuthSession(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: delete auth session begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if err := deleteAuthSessionTx(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: delete auth session commit: %w", err)
	}
	return nil
}

// DeleteUserAuthSessions removes every family for an account.
func (s *SystemStore) DeleteUserAuthSessions(ctx context.Context, userID int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: delete user sessions begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM auth_token WHERE session_id IN (SELECT id FROM auth_session WHERE user_id = ?)`,
		userID); err != nil {
		return fmt.Errorf("storage: delete user session tokens: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM auth_session WHERE user_id = ?`, userID); err != nil {
		return fmt.Errorf("storage: delete user sessions: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: delete user sessions commit: %w", err)
	}
	return nil
}

// DeleteExpiredAuthSessions prunes expired families and stale access tokens.
// Used refresh tokens are kept until their family expires so reuse stays
// detectable.
func (s *SystemStore) DeleteExpiredAuthSessions(ctx context.Context, now int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: prune sessions begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM auth_token WHERE session_id IN (SELECT id FROM auth_session WHERE refresh_expires_at <= ?)`,
		now); err != nil {
		return fmt.Errorf("storage: prune session tokens: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM auth_session WHERE refresh_expires_at <= ?`, now); err != nil {
		return fmt.Errorf("storage: prune sessions: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM auth_token WHERE kind = ? AND expires_at <= ?`, AuthTokenAccess, now); err != nil {
		return fmt.Errorf("storage: prune access tokens: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: prune sessions commit: %w", err)
	}
	return nil
}

// ListAuthSessions returns one account's live families, newest activity first.
func (s *SystemStore) ListAuthSessions(ctx context.Context, userID, now int64) ([]AuthSessionRecord, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, user_id, created_at, last_seen_at, refresh_expires_at,
		        generation, device_hash, ua_hash, ip_prefix, risk
		 FROM auth_session WHERE user_id = ? AND refresh_expires_at > ?
		 ORDER BY last_seen_at DESC, created_at DESC`, userID, now)
	if err != nil {
		return nil, fmt.Errorf("storage: list auth sessions: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []AuthSessionRecord{}
	for rows.Next() {
		rec, err := scanAuthSession(rows)
		if err != nil {
			return nil, fmt.Errorf("storage: scan auth session: %w", err)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// DeleteAuthSessionByPublicID removes one family by its public prefix.
func (s *SystemStore) DeleteAuthSessionByPublicID(ctx context.Context, userID int64, publicID string) error {
	var id string
	err := s.db.QueryRowContext(ctx,
		`SELECT id FROM auth_session WHERE user_id = ? AND substr(id, 1, ?) = ?`,
		userID, len(publicID), publicID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("storage: auth session: %w", ErrNotFound)
	}
	if err != nil {
		return fmt.Errorf("storage: find auth session: %w", err)
	}
	return s.DeleteAuthSession(ctx, id)
}

// DeleteOtherAuthSessions removes every family except keepID.
func (s *SystemStore) DeleteOtherAuthSessions(ctx context.Context, userID int64, keepID string) (int64, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("storage: revoke other sessions begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM auth_token WHERE session_id IN (
		   SELECT id FROM auth_session WHERE user_id = ? AND id != ?)`,
		userID, keepID); err != nil {
		return 0, fmt.Errorf("storage: revoke other session tokens: %w", err)
	}
	res, err := tx.ExecContext(ctx,
		`DELETE FROM auth_session WHERE user_id = ? AND id != ?`, userID, keepID)
	if err != nil {
		return 0, fmt.Errorf("storage: revoke other sessions: %w", err)
	}
	n, _ := res.RowsAffected()
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: revoke other sessions commit: %w", err)
	}
	return n, nil
}

// insertAuthTokenTx stores one token hash.
func insertAuthTokenTx(ctx context.Context, tx *sql.Tx, tokenHash, sessionID, kind string, generation, createdAt, expiresAt int64) error {
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO auth_token (token_hash, session_id, kind, generation, created_at, expires_at, used_at)
		 VALUES (?, ?, ?, ?, ?, ?, 0)`,
		tokenHash, sessionID, kind, generation, createdAt, expiresAt); err != nil {
		return fmt.Errorf("storage: insert auth token: %w", err)
	}
	return nil
}

// deleteAuthSessionTx removes a family and its tokens inside a caller's tx.
func deleteAuthSessionTx(ctx context.Context, tx *sql.Tx, id string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM auth_token WHERE session_id = ?`, id); err != nil {
		return fmt.Errorf("storage: delete auth tokens: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM auth_session WHERE id = ?`, id); err != nil {
		return fmt.Errorf("storage: delete auth session: %w", err)
	}
	return nil
}

// scanAuthSession scans one family row.
func scanAuthSession(sc interface{ Scan(dest ...any) error }) (AuthSessionRecord, error) {
	var rec AuthSessionRecord
	err := sc.Scan(&rec.ID, &rec.UserID, &rec.CreatedAt, &rec.LastSeenAt,
		&rec.RefreshExpiresAt, &rec.Generation, &rec.DeviceHash, &rec.UAHash,
		&rec.IPPrefix, &rec.Risk)
	return rec, err
}

// scanRefreshConsume scans a token joined with its family.
func scanRefreshConsume(sc interface{ Scan(dest ...any) error }) (RefreshConsume, error) {
	var out RefreshConsume
	err := sc.Scan(
		&out.Token.TokenHash, &out.Token.SessionID, &out.Token.Kind,
		&out.Token.Generation, &out.Token.CreatedAt, &out.Token.ExpiresAt,
		&out.Token.UsedAt,
		&out.Session.ID, &out.Session.UserID, &out.Session.CreatedAt,
		&out.Session.LastSeenAt, &out.Session.RefreshExpiresAt,
		&out.Session.Generation, &out.Session.DeviceHash, &out.Session.UAHash,
		&out.Session.IPPrefix, &out.Session.Risk)
	return out, err
}
