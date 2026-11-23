package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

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

func publicSessionID(tokenHash string) string {
	if len(tokenHash) <= sessionIDLen {
		return tokenHash
	}
	return tokenHash[:sessionIDLen]
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
