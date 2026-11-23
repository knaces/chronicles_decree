// Package auth owns global accounts and login sessions. Per-user profile
// and library data live in a separate space (data/users/<id>/).
package auth

import (
	"errors"
	"sync"
	"time"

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
