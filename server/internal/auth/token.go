package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
)

// Token envelope: v1.<base64url(json)>.<base64url(hmac-sha256)>
// The MAC covers "v1.<payload segment>". Payload timestamps are unix
// milliseconds UTC, matching the storage convention.
const tokenVersion = "v1"

const (
	tokenTypeAccess  = "a"
	tokenTypeRefresh = "r"
)

type tokenPayload struct {
	T   string `json:"t"`
	Kid string `json:"kid"`
	Sub string `json:"sub"`
	Fam string `json:"fam"`
	Dev string `json:"dev"`
	Gen int64  `json:"gen"`
	Iat int64  `json:"iat"`
	Exp int64  `json:"exp"`
}

var (
	errInvalidToken = errors.New("auth: invalid token")
	errExpiredToken = errors.New("auth: expired token")
)

func (m *Manager) signToken(p tokenPayload) (string, error) {
	if p.Kid == "" {
		return "", errInvalidToken
	}
	m.keysMu.RLock()
	secret, ok := m.keys[p.Kid]
	m.keysMu.RUnlock()
	if !ok {
		return "", errInvalidToken
	}
	return signTokenWithSecret(p, secret)
}

func signTokenWithSecret(p tokenPayload, secret []byte) (string, error) {
	if p.Kid == "" || len(secret) == 0 {
		return "", errInvalidToken
	}
	body, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	enc := base64.RawURLEncoding
	signingInput := tokenVersion + "." + enc.EncodeToString(body)
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(signingInput))
	return signingInput + "." + enc.EncodeToString(mac.Sum(nil)), nil
}

// parseToken verifies the envelope signature, token type, and (unless
// ignoreExpiry) expiry. The payload is decoded before signature verification
// only to pick the signing key by kid; the MAC is always checked in constant
// time before any claim is trusted.
func (m *Manager) parseToken(token, wantType string, ignoreExpiry bool) (tokenPayload, error) {
	var zero tokenPayload
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != tokenVersion {
		return zero, errInvalidToken
	}
	enc := base64.RawURLEncoding
	macBytes, err := enc.DecodeString(parts[2])
	if err != nil || len(macBytes) != sha256.Size {
		return zero, errInvalidToken
	}
	body, err := enc.DecodeString(parts[1])
	if err != nil {
		return zero, errInvalidToken
	}
	var p tokenPayload
	if err := json.Unmarshal(body, &p); err != nil {
		return zero, errInvalidToken
	}
	m.keysMu.RLock()
	secret, ok := m.keys[p.Kid]
	m.keysMu.RUnlock()
	if !ok || p.Kid == "" {
		return zero, errInvalidToken
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(macBytes, mac.Sum(nil)) {
		return zero, errInvalidToken
	}
	if p.T != wantType {
		return zero, errInvalidToken
	}
	if !ignoreExpiry && m.nowMs() >= p.Exp {
		return zero, errExpiredToken
	}
	if p.Sub == "" || p.Fam == "" || p.Gen < 1 {
		return zero, errInvalidToken
	}
	return p, nil
}
