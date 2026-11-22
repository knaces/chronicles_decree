// Package auth owns global accounts and login sessions. Per-user profile
// and library data live in a separate space (data/users/<id>/).
package auth

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

const (
	ModeSingle = "single"
	ModeMulti  = "multi"

	RoleAdmin = "admin"
	RoleUser  = "user"

	modeKey        = "auth.mode"
	invitationTTL  = 72 * time.Hour
	sessionIDLen   = 16
	passwordIter   = 600_000
	passwordKeyLen = 32
)

var (
	// ErrInvalidCredentials reports a failed username/password check.
	ErrInvalidCredentials = errors.New("auth: invalid credentials")
	// ErrUnauthenticated reports a missing/expired session.
	ErrUnauthenticated = errors.New("auth: authentication required")
	// ErrUsernameTaken reports a duplicate account.
	ErrUsernameTaken = errors.New("auth: username already exists")
	// ErrLastAdmin reports an attempt to remove the final admin.
	ErrLastAdmin = errors.New("auth: at least one admin is required")
	// ErrInvalidInvitation reports a missing, used, or expired invite.
	ErrInvalidInvitation = errors.New("auth: invitation is invalid or expired")
)

// Account is the public account shape (never includes the password hash).
type Account struct {
	ID            int64  `json:"id"`
	Username      string `json:"username"`
	Role          string `json:"role"`
	PasswordSet   bool   `json:"password_set"`
	InvitePending bool   `json:"invite_pending,omitempty"`
	CreatedAt     int64  `json:"created_at"`
	LastLoginAt   int64  `json:"last_login_at,omitempty"`
}

// SessionInfo is the public session metadata for account management.
type SessionInfo struct {
	ID         string `json:"id"`
	CreatedAt  int64  `json:"created_at"`
	LastSeenAt int64  `json:"last_seen_at"`
	Current    bool   `json:"current"`
	Risk       string `json:"risk,omitempty"`
}

// DeviceInfo is the request's attestation signals. Token is the raw device
// cookie value (hashed before storage); UA and IP are risk signals only.
type DeviceInfo struct {
	Token     string
	UserAgent string
	IP        string
}

// InviteInfo is the pre-acceptance invite view.
type InviteInfo struct {
	Username  string `json:"username"`
	Role      string `json:"role"`
	ExpiresAt int64  `json:"expires_at"`
}

// IsAdmin reports whether this account may change system settings.
func (a Account) IsAdmin() bool { return a.Role == RoleAdmin }

// Manager owns accounts, sessions, and the auth mode.
type Manager struct {
	store  *storage.SystemStore
	now    func() time.Time
	mu     sync.Mutex
	key    []byte
	keyErr error
}

// New wraps the global system store and loads the session signing key.
func New(store *storage.SystemStore) *Manager {
	m := &Manager{store: store, now: time.Now}
	m.key, m.keyErr = loadOrCreateSessionKey(store.DataDir())
	return m
}

// Mode returns the current auth mode (defaults to single).
func (m *Manager) Mode(ctx context.Context) (string, error) {
	mode, err := m.store.GetConfig(ctx, modeKey)
	if err != nil {
		return "", err
	}
	switch mode {
	case ModeMulti:
		return ModeMulti, nil
	case "", ModeSingle:
		return ModeSingle, nil
	default:
		return ModeSingle, fmt.Errorf("%w: unknown auth mode %q", apperr.ErrValidation, mode)
	}
}

// SetMode validates and stores the auth mode.
func (m *Manager) SetMode(ctx context.Context, mode string) error {
	mode = strings.TrimSpace(strings.ToLower(mode))
	if mode != ModeSingle && mode != ModeMulti {
		return fmt.Errorf("%w: auth mode must be single or multi", apperr.ErrValidation)
	}
	if mode == ModeMulti {
		missing, err := m.store.CountUsersWithoutPassword(ctx)
		if err != nil {
			return err
		}
		if missing > 0 {
			return fmt.Errorf("%w: every account needs a password before multiuser mode", apperr.ErrValidation)
		}
	}
	return m.store.SetConfig(ctx, modeKey, mode)
}

// Count returns the number of accounts.
func (m *Manager) Count(ctx context.Context) (int, error) {
	return m.store.CountUsers(ctx)
}

// SetupRequired reports whether no account exists yet.
func (m *Manager) SetupRequired(ctx context.Context) (bool, error) {
	n, err := m.Count(ctx)
	return n == 0, err
}

// Create adds an account. The password is required for multiuser use.
func (m *Manager) Create(ctx context.Context, username, password, role string) (Account, error) {
	username = normalizeUsername(username)
	if username == "" {
		return Account{}, fmt.Errorf("%w: username is required", apperr.ErrValidation)
	}
	role = normalizeRole(role)
	if role == "" {
		role = RoleUser
	}
	if role != RoleAdmin && role != RoleUser {
		return Account{}, fmt.Errorf("%w: invalid role %q", apperr.ErrValidation, role)
	}
	hash, err := hashPassword(password)
	if err != nil {
		return Account{}, err
	}
	if _, err := m.store.GetUserByUsername(ctx, username); err == nil {
		return Account{}, ErrUsernameTaken
	} else if !errors.Is(err, storage.ErrNotFound) {
		return Account{}, err
	}
	rec, err := m.store.CreateUser(ctx, username, hash, role)
	if err != nil {
		return Account{}, err
	}
	return accountFrom(rec), nil
}

// CreateBootstrap inserts the first account without requiring a password.
// Single-user mode relies on this; the account can set a password before
// switching to multiuser.
func (m *Manager) CreateBootstrap(ctx context.Context, username, role string) (Account, error) {
	username = normalizeUsername(username)
	if username == "" {
		username = "user"
	}
	role = normalizeRole(role)
	if role == "" {
		role = RoleAdmin
	}
	if role != RoleAdmin && role != RoleUser {
		return Account{}, fmt.Errorf("%w: invalid role %q", apperr.ErrValidation, role)
	}
	rec, err := m.store.CreateUser(ctx, username, "", role)
	if err != nil {
		return Account{}, err
	}
	return accountFrom(rec), nil
}

// CreatePending inserts an inactive account for an invitation. It has no
// password until the invite is accepted.
func (m *Manager) CreatePending(ctx context.Context, username, role string) (Account, error) {
	username = normalizeUsername(username)
	if username == "" {
		return Account{}, fmt.Errorf("%w: username is required", apperr.ErrValidation)
	}
	role = normalizeRole(role)
	if role == "" {
		role = RoleUser
	}
	if role != RoleAdmin && role != RoleUser {
		return Account{}, fmt.Errorf("%w: invalid role %q", apperr.ErrValidation, role)
	}
	if _, err := m.store.GetUserByUsername(ctx, username); err == nil {
		return Account{}, ErrUsernameTaken
	} else if !errors.Is(err, storage.ErrNotFound) {
		return Account{}, err
	}
	rec, err := m.store.CreateUser(ctx, username, "", role)
	if err != nil {
		return Account{}, err
	}
	return accountFrom(rec), nil
}

// Authenticate checks a username/password pair.
func (m *Manager) Authenticate(ctx context.Context, username, password string) (Account, error) {
	username = normalizeUsername(username)
	rec, err := m.store.GetUserByUsername(ctx, username)
	if errors.Is(err, storage.ErrNotFound) {
		return Account{}, ErrInvalidCredentials
	}
	if err != nil {
		return Account{}, err
	}
	if rec.PasswordHash == "" || !verifyPassword(rec.PasswordHash, password) {
		return Account{}, ErrInvalidCredentials
	}
	_ = m.store.TouchLogin(ctx, rec.ID)
	rec.LastLoginAt = m.now().Unix()
	return accountFrom(rec), nil
}

// List returns all accounts ordered by username.
func (m *Manager) List(ctx context.Context) ([]Account, error) {
	recs, err := m.store.ListUsers(ctx)
	if err != nil {
		return nil, err
	}
	pending, err := m.store.ListInvitationUserIDs(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Account, 0, len(recs))
	for _, rec := range recs {
		acct := accountFrom(rec)
		acct.InvitePending = pending[rec.ID]
		out = append(out, acct)
	}
	return out, nil
}

// Get returns one account by id.
func (m *Manager) Get(ctx context.Context, id int64) (Account, error) {
	rec, err := m.store.GetUserByID(ctx, id)
	if err != nil {
		return Account{}, err
	}
	return accountFrom(rec), nil
}

// SetPassword changes an account password and activates a pending invite.
func (m *Manager) SetPassword(ctx context.Context, id int64, password string) error {
	hash, err := hashPassword(password)
	if err != nil {
		return err
	}
	if err := m.store.UpdatePassword(ctx, id, hash); err != nil {
		return err
	}
	return m.store.DeleteInvitationByUser(ctx, id)
}

// ClearPassword removes a password. Callers must restrict this to single
// mode and clear the account's sessions.
func (m *Manager) ClearPassword(ctx context.Context, id int64) error {
	return m.store.UpdatePassword(ctx, id, "")
}

// VerifyPassword checks one account's current password.
func (m *Manager) VerifyPassword(ctx context.Context, id int64, password string) error {
	rec, err := m.store.GetUserByID(ctx, id)
	if err != nil {
		return err
	}
	if rec.PasswordHash == "" || !verifyPassword(rec.PasswordHash, password) {
		return ErrInvalidCredentials
	}
	return nil
}

// SetRole changes an account role. The last admin must remain admin.
func (m *Manager) SetRole(ctx context.Context, id int64, role string) error {
	role = normalizeRole(role)
	if role != RoleAdmin && role != RoleUser {
		return fmt.Errorf("%w: invalid role %q", apperr.ErrValidation, role)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, err := m.store.GetUserByID(ctx, id)
	if err != nil {
		return err
	}
	mode, err := m.Mode(ctx)
	if err != nil {
		return err
	}
	if mode == ModeSingle && id == 1 && role != RoleAdmin {
		return fmt.Errorf("%w: switch to multiuser before demoting the single-mode account", apperr.ErrValidation)
	}
	if rec.Role == RoleAdmin && role != RoleAdmin && activeAdminRecord(rec, mode) {
		admins, err := m.activeAdminCount(ctx)
		if err != nil {
			return err
		}
		if admins <= 1 {
			return ErrLastAdmin
		}
	}
	return m.store.SetRole(ctx, id, role)
}

// EnsureDeletable checks the last-admin rule before filesystem deletion.
func (m *Manager) EnsureDeletable(ctx context.Context, id int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.ensureDeletableLocked(ctx, id)
}

// activeAdminCount counts admins that can actually administer the server.
// Pending/passwordless admins do not count in multiuser mode. In single
// mode, passwordless user 1 is still the implicit admin.
func (m *Manager) activeAdminCount(ctx context.Context) (int, error) {
	admins, err := m.store.CountAdmins(ctx)
	if err != nil {
		return 0, err
	}
	pending, err := m.store.CountPasswordlessAdmins(ctx)
	if err != nil {
		return 0, err
	}
	active := admins - pending
	mode, err := m.Mode(ctx)
	if err != nil {
		return 0, err
	}
	if mode == ModeSingle && admins > 0 {
		primary, err := m.Get(ctx, 1)
		if err == nil && primary.Role == RoleAdmin && !primary.PasswordSet {
			active++
		}
	}
	return active, nil
}

func (m *Manager) ensureDeletableLocked(ctx context.Context, id int64) error {
	rec, err := m.store.GetUserByID(ctx, id)
	if err != nil {
		return err
	}
	mode, err := m.Mode(ctx)
	if err != nil {
		return err
	}
	if mode == ModeSingle && id == 1 {
		return fmt.Errorf("%w: switch to multiuser before deleting the single-mode account", apperr.ErrValidation)
	}
	if !activeAdminRecord(rec, mode) {
		return nil
	}
	admins, err := m.activeAdminCount(ctx)
	if err != nil {
		return err
	}
	if admins <= 1 {
		return ErrLastAdmin
	}
	return nil
}

func activeAdminRecord(rec storage.AccountRecord, mode string) bool {
	if rec.Role != RoleAdmin {
		return false
	}
	if rec.PasswordHash != "" {
		return true
	}
	return mode == ModeSingle && rec.ID == 1
}

// Delete removes an account and its sessions. The last admin is protected.
func (m *Manager) Delete(ctx context.Context, id int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.ensureDeletableLocked(ctx, id); err != nil {
		return err
	}
	if err := m.store.DeleteInvitationByUser(ctx, id); err != nil {
		return err
	}
	if err := m.store.DeleteUserAuthSessions(ctx, id); err != nil {
		return err
	}
	return m.store.DeleteUser(ctx, id)
}

// DeleteAllSessions removes every session family for one account.
func (m *Manager) DeleteAllSessions(ctx context.Context, userID int64) error {
	return m.store.DeleteUserAuthSessions(ctx, userID)
}

// NewSession creates an access token (test/back-compat helper).
func (m *Manager) NewSession(ctx context.Context, userID int64) (string, time.Time, error) {
	return m.NewSessionWithDevice(ctx, userID, DeviceInfo{})
}

// NewSessionWithDevice creates an access token bound to the login device.
// The refresh token is issued by NewSessionTokens for the HTTP cookie layer.
func (m *Manager) NewSessionWithDevice(ctx context.Context, userID int64, dev DeviceInfo) (string, time.Time, error) {
	tokens, err := m.NewSessionTokens(ctx, userID, dev)
	if err != nil {
		return "", time.Time{}, err
	}
	return tokens.Access, tokens.AccessExpires, nil
}

// Session resolves an access token into an account.
func (m *Manager) Session(ctx context.Context, token string) (Account, error) {
	acct, _, err := m.SessionWithDevice(ctx, token, DeviceInfo{})
	return acct, err
}

// SessionWithDevice also evaluates the request's attestation signals and
// returns a risk verdict ("" when consistent, or device/ua/ip changed). A
// mismatch never invalidates the session: the caller may step up or show it.
func (m *Manager) SessionWithDevice(ctx context.Context, token string, dev DeviceInfo) (Account, string, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return Account{}, "", ErrUnauthenticated
	}
	now := m.now()
	rec, err := m.store.AuthSessionForAccess(ctx, hashToken(token), now.Unix())
	if errors.Is(err, storage.ErrNotFound) {
		return Account{}, "", ErrUnauthenticated
	}
	if err != nil {
		return Account{}, "", err
	}
	acct, err := m.store.GetUserByID(ctx, rec.UserID)
	if errors.Is(err, storage.ErrNotFound) {
		_ = m.store.DeleteAuthSession(ctx, rec.ID)
		return Account{}, "", ErrUnauthenticated
	}
	if err != nil {
		return Account{}, "", err
	}
	risk := m.attest(ctx, rec, dev)
	// Avoid a DB write on every request.
	if now.Sub(time.Unix(rec.LastSeenAt, 0)) >= time.Hour {
		_ = m.store.TouchAuthSession(ctx, rec.ID, now.Unix())
	}
	return accountFrom(acct), risk, nil
}

// attest compares the request signals with the stored binding. The device
// token is the identity; UA class and IP subnet are risk signals only, so a
// VPN/mobile change marks the session instead of forcing a logout.
func (m *Manager) attest(ctx context.Context, rec storage.AuthSessionRecord, dev DeviceInfo) string {
	device := deviceHash(dev.Token)
	if device != "" && rec.DeviceHash == "" {
		_ = m.store.BindAuthSessionDevice(ctx, rec.ID, device)
		rec.DeviceHash = device
	}
	ua := uaHash(dev.UserAgent)
	ip := ipPrefix(dev.IP)
	// Only fill an unbound signal; a mismatch is a risk verdict, not a new
	// baseline. Step-up re-binds all signals after the password check.
	if ua != "" && rec.UAHash == "" {
		rec.UAHash = ua
	}
	if ip != "" && rec.IPPrefix == "" {
		rec.IPPrefix = ip
	}
	risk := ""
	switch {
	case device != "" && rec.DeviceHash != "" && device != rec.DeviceHash:
		risk = "device-changed"
	case ua != "" && rec.UAHash != "" && ua != rec.UAHash:
		risk = "ua-changed"
	case ip != "" && rec.IPPrefix != "" && ip != rec.IPPrefix:
		risk = "ip-changed"
	}
	if ua != "" || ip != "" || risk != "" {
		_ = m.store.AttestAuthSession(ctx, rec.ID, rec.UAHash, rec.IPPrefix, risk)
	}
	return risk
}

// deviceHash hashes the raw device cookie before storage.
func deviceHash(token string) string {
	token = strings.TrimSpace(token)
	if token == "" {
		return ""
	}
	return hashToken(token)
}

func uaHash(ua string) string {
	ua = strings.TrimSpace(ua)
	if ua == "" {
		return ""
	}
	return hashToken(ua)
}

// ipPrefix keeps only a coarse network identity: /24 for IPv4, /64 for IPv6.
func ipPrefix(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	addr, err := netip.ParseAddr(raw)
	if err != nil {
		return raw
	}
	addr = addr.Unmap()
	if addr.Is4() {
		prefix, err := addr.Prefix(24)
		if err == nil {
			return prefix.String()
		}
		return addr.String()
	}
	prefix, err := addr.Prefix(64)
	if err != nil {
		return addr.String()
	}
	return prefix.String()
}

// Logout removes the family owning one token.
func (m *Manager) Logout(ctx context.Context, token string) error {
	return m.LogoutTokens(ctx, token, "")
}

// ListSessions returns safe session metadata for one account.
func (m *Manager) ListSessions(ctx context.Context, userID int64, currentToken string) ([]SessionInfo, error) {
	recs, err := m.store.ListAuthSessions(ctx, userID, m.now().Unix())
	if err != nil {
		return nil, err
	}
	currentID := ""
	if token := strings.TrimSpace(currentToken); token != "" {
		if id, err := m.store.SessionIDForToken(ctx, hashToken(token)); err == nil {
			currentID = id
		}
	}
	out := make([]SessionInfo, 0, len(recs))
	for _, rec := range recs {
		out = append(out, SessionInfo{
			ID:         publicSessionID(rec.ID),
			CreatedAt:  rec.CreatedAt,
			LastSeenAt: rec.LastSeenAt,
			Current:    currentID != "" && rec.ID == currentID,
			Risk:       rec.Risk,
		})
	}
	return out, nil
}

// RevokeSession removes one session family owned by the account.
func (m *Manager) RevokeSession(ctx context.Context, userID int64, publicID string) error {
	publicID = strings.TrimSpace(publicID)
	if len(publicID) != sessionIDLen {
		return fmt.Errorf("%w: invalid session id", apperr.ErrValidation)
	}
	return m.store.DeleteAuthSessionByPublicID(ctx, userID, publicID)
}

// RevokeOtherSessions removes every family except the current one.
func (m *Manager) RevokeOtherSessions(ctx context.Context, userID int64, currentToken string) (int64, error) {
	currentToken = strings.TrimSpace(currentToken)
	if currentToken == "" {
		return 0, fmt.Errorf("%w: no current session", apperr.ErrValidation)
	}
	id, err := m.SessionIDForTokens(ctx, currentToken, "")
	if err != nil {
		return 0, fmt.Errorf("%w: no current session", apperr.ErrValidation)
	}
	return m.store.DeleteOtherAuthSessions(ctx, userID, id)
}

// CleanupSessions prunes expired families and access tokens.
func (m *Manager) CleanupSessions(ctx context.Context) error {
	return m.store.DeleteExpiredAuthSessions(ctx, m.now().Unix())
}

// CreateInvitation issues a single pending invite for an account.
func (m *Manager) CreateInvitation(ctx context.Context, userID int64) (string, time.Time, error) {
	rec, err := m.store.GetUserByID(ctx, userID)
	if err != nil {
		return "", time.Time{}, err
	}
	if rec.PasswordHash != "" {
		return "", time.Time{}, fmt.Errorf("%w: account already has a password", apperr.ErrValidation)
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", time.Time{}, fmt.Errorf("auth: invite token: %w", err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw[:])
	expires := m.now().Add(invitationTTL)
	if err := m.store.UpsertInvitation(ctx, hashToken(token), userID, expires.Unix()); err != nil {
		return "", time.Time{}, err
	}
	return token, expires, nil
}

// ValidateInvitation resolves a pending invite without consuming it.
func (m *Manager) ValidateInvitation(ctx context.Context, token string) (InviteInfo, error) {
	acct, expires, err := m.invitationAccount(ctx, token)
	if err != nil {
		return InviteInfo{}, err
	}
	return InviteInfo{Username: acct.Username, Role: acct.Role, ExpiresAt: expires.Unix()}, nil
}

// AcceptInvitation sets the account password and consumes the invite.
func (m *Manager) AcceptInvitation(ctx context.Context, token, password string) (Account, error) {
	acct, _, err := m.invitationAccount(ctx, token)
	if err != nil {
		return Account{}, err
	}
	hash, err := hashPassword(password)
	if err != nil {
		return Account{}, err
	}
	if err := m.store.UpdatePassword(ctx, acct.ID, hash); err != nil {
		return Account{}, err
	}
	if err := m.store.DeleteInvitation(ctx, hashToken(token)); err != nil {
		return Account{}, err
	}
	return m.Get(ctx, acct.ID)
}

// CancelInvitation removes a pending invite for an account.
func (m *Manager) CancelInvitation(ctx context.Context, userID int64) error {
	return m.store.DeleteInvitationByUser(ctx, userID)
}

func (m *Manager) invitationAccount(ctx context.Context, token string) (Account, time.Time, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	rec, err := m.store.GetInvitation(ctx, hashToken(token))
	if errors.Is(err, storage.ErrNotFound) {
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	if err != nil {
		return Account{}, time.Time{}, err
	}
	expires := time.Unix(rec.ExpiresAt, 0)
	if !expires.After(m.now()) {
		_ = m.store.DeleteInvitation(ctx, rec.TokenHash)
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	acct, err := m.Get(ctx, rec.UserID)
	if err != nil {
		return Account{}, time.Time{}, err
	}
	if acct.PasswordSet {
		_ = m.store.DeleteInvitation(ctx, rec.TokenHash)
		return Account{}, time.Time{}, ErrInvalidInvitation
	}
	return acct, expires, nil
}

// CleanupInvitations prunes expired invites.
func (m *Manager) CleanupInvitations(ctx context.Context) error {
	return m.store.DeleteExpiredInvitations(ctx)
}

func normalizeUsername(username string) string {
	return strings.ToLower(strings.TrimSpace(username))
}

func normalizeRole(role string) string {
	return strings.ToLower(strings.TrimSpace(role))
}

func publicSessionID(tokenHash string) string {
	if len(tokenHash) <= sessionIDLen {
		return tokenHash
	}
	return tokenHash[:sessionIDLen]
}

func accountFrom(rec storage.AccountRecord) Account {
	return Account{
		ID: rec.ID, Username: rec.Username, Role: rec.Role,
		PasswordSet: rec.PasswordHash != "",
		CreatedAt:   rec.CreatedAt, LastLoginAt: rec.LastLoginAt,
	}
}

func hashPassword(password string) (string, error) {
	if len(strings.TrimSpace(password)) < 8 {
		return "", fmt.Errorf("%w: password must be at least 8 characters", apperr.ErrValidation)
	}
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("auth: password salt: %w", err)
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, passwordIter, passwordKeyLen)
	if err != nil {
		return "", fmt.Errorf("auth: hash password: %w", err)
	}
	return fmt.Sprintf("pbkdf2-sha256$%d$%s$%s", passwordIter,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(key)), nil
}

func verifyPassword(encoded, password string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2-sha256" {
		return false
	}
	var iter int
	if _, err := fmt.Sscanf(parts[1], "%d", &iter); err != nil || iter < 1 {
		return false
	}
	salt, err := base64.RawStdEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}
	want, err := base64.RawStdEncoding.DecodeString(parts[3])
	if err != nil {
		return false
	}
	got, err := pbkdf2.Key(sha256.New, password, salt, iter, len(want))
	if err != nil {
		return false
	}
	return subtle.ConstantTimeCompare(got, want) == 1
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
