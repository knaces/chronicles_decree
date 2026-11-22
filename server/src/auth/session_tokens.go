package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"chronicles-decree/server/src/storage"
)

// Tokens is one issued token pair. A rotation grace replay leaves Refresh
// empty (the browser keeps the current refresh cookie).
type Tokens struct {
	SessionID      string
	Access         string
	AccessExpires  time.Time
	Refresh        string
	RefreshExpires time.Time
}

const (
	// accessTTL bounds a stolen access token; the refresh token renews it.
	accessTTL = 15 * time.Minute
	// refreshTTL is the session lifetime (sliding on rotation).
	refreshTTL = 30 * 24 * time.Hour
	// refreshGrace tolerates parallel requests that all present the same
	// refresh token after the access token expired.
	refreshGrace = 30 * time.Second
	// sessionKeyFile is the server-side HMAC key for the refresh envelope.
	sessionKeyFile = "session.key"
	// refreshVersion prefixes the authenticated refresh envelope.
	refreshVersion = "v1"
)

// refreshClaims is the authenticated refresh envelope payload: the family id,
// owning account, device binding, rotation generation, and lifetime. The
// envelope is signed with the server session key; only the whole token's hash
// is stored.
type refreshClaims struct {
	Session    string `json:"sid"`
	User       int64  `json:"uid"`
	Device     string `json:"did"`
	Generation int64  `json:"gen"`
	IssuedAt   int64  `json:"iat"`
	ExpiresAt  int64  `json:"exp"`
}

// loadOrCreateSessionKey reads or creates the server's 32-byte HMAC key.
func loadOrCreateSessionKey(dataDir string) ([]byte, error) {
	path := filepath.Join(dataDir, sessionKeyFile)
	raw, err := os.ReadFile(path)
	if err == nil {
		if len(raw) < 32 {
			return nil, fmt.Errorf("auth: session key %q is too short", path)
		}
		return raw[:32], nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("auth: read session key: %w", err)
	}
	var key [32]byte
	if _, err := rand.Read(key[:]); err != nil {
		return nil, fmt.Errorf("auth: generate session key: %w", err)
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("auth: create data dir: %w", err)
	}
	if err := os.WriteFile(path, key[:], 0o600); err != nil {
		return nil, fmt.Errorf("auth: write session key: %w", err)
	}
	return key[:], nil
}

func randomTokenRaw(size int) (string, error) {
	raw := make([]byte, size)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("auth: token: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

// signRefresh builds the authenticated refresh token.
func (m *Manager) signRefresh(claims refreshClaims) (string, error) {
	if m.keyErr != nil {
		return "", m.keyErr
	}
	body, err := json.Marshal(claims)
	if err != nil {
		return "", fmt.Errorf("auth: refresh claims: %w", err)
	}
	payload := base64.RawURLEncoding.EncodeToString(body)
	mac := hmac.New(sha256.New, m.key)
	mac.Write([]byte(refreshVersion + "." + payload))
	return refreshVersion + "." + payload + "." +
		base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

// verifyRefresh authenticates and decodes a refresh token. Every failure is
// ErrUnauthenticated so callers never leak which check failed.
func (m *Manager) verifyRefresh(token string) (refreshClaims, error) {
	token = strings.TrimSpace(token)
	if token == "" || m.keyErr != nil {
		return refreshClaims{}, ErrUnauthenticated
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != refreshVersion {
		return refreshClaims{}, ErrUnauthenticated
	}
	mac := hmac.New(sha256.New, m.key)
	mac.Write([]byte(refreshVersion + "." + parts[1]))
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !hmac.Equal(sig, mac.Sum(nil)) {
		return refreshClaims{}, ErrUnauthenticated
	}
	body, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return refreshClaims{}, ErrUnauthenticated
	}
	var claims refreshClaims
	if err := json.Unmarshal(body, &claims); err != nil {
		return refreshClaims{}, ErrUnauthenticated
	}
	if claims.Session == "" || claims.User == 0 ||
		claims.ExpiresAt <= m.now().Unix() {
		return refreshClaims{}, ErrUnauthenticated
	}
	return claims, nil
}

// NewSessionTokens creates a login family and its first access/refresh pair.
func (m *Manager) NewSessionTokens(ctx context.Context, userID int64, dev DeviceInfo) (Tokens, error) {
	now := m.now()
	sessionID, err := randomTokenRaw(16)
	if err != nil {
		return Tokens{}, err
	}
	access, err := randomTokenRaw(32)
	if err != nil {
		return Tokens{}, err
	}
	device := deviceHash(dev.Token)
	accessExpires := now.Add(accessTTL)
	refreshExpires := now.Add(refreshTTL)
	refresh, err := m.signRefresh(refreshClaims{
		Session: sessionID, User: userID, Device: device, Generation: 0,
		IssuedAt: now.Unix(), ExpiresAt: refreshExpires.Unix(),
	})
	if err != nil {
		return Tokens{}, err
	}
	rec := storage.AuthSessionRecord{
		ID: sessionID, UserID: userID,
		CreatedAt: now.Unix(), LastSeenAt: now.Unix(),
		RefreshExpiresAt: refreshExpires.Unix(),
		DeviceHash:       device, UAHash: uaHash(dev.UserAgent), IPPrefix: ipPrefix(dev.IP),
	}
	if err := m.store.CreateAuthSession(ctx, rec,
		hashToken(access), accessExpires.Unix(),
		hashToken(refresh), refreshExpires.Unix()); err != nil {
		return Tokens{}, err
	}
	return Tokens{
		SessionID: sessionID, Access: access, AccessExpires: accessExpires,
		Refresh: refresh, RefreshExpires: refreshExpires,
	}, nil
}

// RefreshSession verifies a refresh token and rotates the family. A replay
// inside the grace window returns a fresh access token only. Reuse after the
// window revokes the family.
func (m *Manager) RefreshSession(ctx context.Context, refresh string, dev DeviceInfo) (Tokens, Account, string, error) {
	claims, err := m.verifyRefresh(refresh)
	if err != nil {
		return Tokens{}, Account{}, "", ErrUnauthenticated
	}
	device := deviceHash(dev.Token)
	if claims.Device != "" && device != claims.Device {
		return Tokens{}, Account{}, "", ErrUnauthenticated
	}
	now := m.now()
	consumed, err := m.store.ConsumeRefreshToken(ctx, hashToken(refresh), now.Unix(),
		int64(refreshGrace/time.Second))
	if errors.Is(err, storage.ErrTokenReuse) {
		return Tokens{}, Account{}, "", ErrUnauthenticated
	}
	if err != nil {
		return Tokens{}, Account{}, "", ErrUnauthenticated
	}
	if consumed.Session.ID != claims.Session || consumed.Session.UserID != claims.User {
		return Tokens{}, Account{}, "", ErrUnauthenticated
	}
	acct, err := m.store.GetUserByID(ctx, consumed.Session.UserID)
	if err != nil {
		_ = m.store.DeleteAuthSession(ctx, consumed.Session.ID)
		return Tokens{}, Account{}, "", ErrUnauthenticated
	}
	access, err := randomTokenRaw(32)
	if err != nil {
		return Tokens{}, Account{}, "", err
	}
	accessExpires := now.Add(accessTTL)
	if consumed.Grace {
		if err := m.store.CreateAuthAccessToken(ctx, consumed.Session.ID,
			hashToken(access), accessExpires.Unix(), now.Unix()); err != nil {
			return Tokens{}, Account{}, "", err
		}
		risk := m.attest(ctx, consumed.Session, dev)
		return Tokens{
			SessionID: consumed.Session.ID, Access: access, AccessExpires: accessExpires,
		}, accountFrom(acct), risk, nil
	}
	refreshExpires := now.Add(refreshTTL)
	next, err := m.signRefresh(refreshClaims{
		Session: consumed.Session.ID, User: consumed.Session.UserID,
		Device: consumed.Session.DeviceHash, Generation: consumed.Session.Generation + 1,
		IssuedAt: now.Unix(), ExpiresAt: refreshExpires.Unix(),
	})
	if err != nil {
		return Tokens{}, Account{}, "", err
	}
	if err := m.store.RotateAuthSession(ctx, consumed.Session.ID,
		hashToken(access), accessExpires.Unix(),
		hashToken(next), refreshExpires.Unix(), now.Unix()); err != nil {
		return Tokens{}, Account{}, "", err
	}
	risk := m.attest(ctx, consumed.Session, dev)
	return Tokens{
		SessionID: consumed.Session.ID, Access: access, AccessExpires: accessExpires,
		Refresh: next, RefreshExpires: refreshExpires,
	}, accountFrom(acct), risk, nil
}

// ResolveSession accepts a live access token, or falls back to rotating a
// refresh token. The returned tokens are non-nil only when the browser must
// update a cookie.
func (m *Manager) ResolveSession(ctx context.Context, access, refresh string, dev DeviceInfo) (Account, *Tokens, string, error) {
	if strings.TrimSpace(access) != "" {
		acct, risk, err := m.SessionWithDevice(ctx, access, dev)
		if err == nil {
			return acct, nil, risk, nil
		}
	}
	if strings.TrimSpace(refresh) == "" {
		return Account{}, nil, "", ErrUnauthenticated
	}
	tokens, acct, risk, err := m.RefreshSession(ctx, refresh, dev)
	if err != nil {
		return Account{}, nil, "", ErrUnauthenticated
	}
	return acct, &tokens, risk, nil
}

// SessionIDForTokens resolves the family owning either token.
func (m *Manager) SessionIDForTokens(ctx context.Context, access, refresh string) (string, error) {
	for _, token := range []string{access, refresh} {
		token = strings.TrimSpace(token)
		if token == "" {
			continue
		}
		id, err := m.store.SessionIDForToken(ctx, hashToken(token))
		if err == nil {
			return id, nil
		}
		if !errors.Is(err, storage.ErrNotFound) {
			return "", err
		}
	}
	return "", ErrUnauthenticated
}

// LogoutTokens revokes the family owning either token. It is idempotent.
func (m *Manager) LogoutTokens(ctx context.Context, access, refresh string) error {
	id, err := m.SessionIDForTokens(ctx, access, refresh)
	if errors.Is(err, ErrUnauthenticated) {
		return nil
	}
	if err != nil {
		return err
	}
	return m.store.DeleteAuthSession(ctx, id)
}

// ClearRiskTokens verifies and re-binds the family owning either token after
// a password step-up: the current device/UA/IP becomes the baseline.
func (m *Manager) ClearRiskTokens(ctx context.Context, access, refresh string, dev DeviceInfo) error {
	id, err := m.SessionIDForTokens(ctx, access, refresh)
	if err != nil {
		return err
	}
	return m.store.RebindAuthSession(ctx, id,
		deviceHash(dev.Token), uaHash(dev.UserAgent), ipPrefix(dev.IP))
}
