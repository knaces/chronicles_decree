package auth

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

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

func normalizeUsername(username string) string {
	return strings.ToLower(strings.TrimSpace(username))
}

func normalizeRole(role string) string {
	return strings.ToLower(strings.TrimSpace(role))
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
