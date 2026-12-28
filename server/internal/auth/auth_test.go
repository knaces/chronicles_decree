package auth

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

var testBaseTime = time.UnixMilli(1_700_000_000_000).UTC()

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func newFakeClock(start time.Time) *fakeClock {
	return &fakeClock{t: start}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func testPolicy() Policy {
	return Policy{
		AccessTTL:         15 * time.Minute,
		RefreshTTL:        30 * 24 * time.Hour,
		Grace:             30 * time.Second,
		InviteTTL:         72 * time.Hour,
		PasswordMinLength: 8,
		PBKDF2Iterations:  500,
		Throttle: ThrottlePolicy{
			MaxAttempts: 5,
			Window:      5 * time.Minute,
			Lockout:     5 * time.Minute,
		},
	}
}

func openTestManager(t *testing.T, policy Policy) (*Manager, *storage.DB, *fakeClock) {
	t.Helper()
	db, err := storage.Open(context.Background(), filepath.Join(t.TempDir(), "system.db"), storage.System)
	if err != nil {
		t.Fatalf("open storage: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	clock := newFakeClock(testBaseTime)
	m, err := Open(db, policy, clock.Now)
	if err != nil {
		t.Fatalf("open auth: %v", err)
	}
	return m, db, clock
}

func testCI() ClientInfo {
	return ClientInfo{IP: "192.168.1.10", UserAgent: "TestAgent/1.0", Loopback: true}
}

func ctx() context.Context { return context.Background() }

func setupAdmin(t *testing.T, m *Manager, ci ClientInfo) Session {
	t.Helper()
	sess, err := m.Setup(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("setup: %v", err)
	}
	return sess
}

func authenticate(t *testing.T, m *Manager, sess Session, ci ClientInfo) AuthContext {
	t.Helper()
	ac, err := m.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, ci)
	if err != nil {
		t.Fatalf("authenticate: %v", err)
	}
	return ac
}

func dbCount(t *testing.T, m *Manager, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := m.db.Read(ctx(), func(tx storage.Tx) error {
		return tx.QueryRow(ctx(), query, args...).Scan(&n)
	}); err != nil {
		t.Fatalf("db count query failed: %v", err)
	}
	return n
}

func dbString(t *testing.T, m *Manager, query string, args ...any) string {
	t.Helper()
	var s string
	if err := m.db.Read(ctx(), func(tx storage.Tx) error {
		return tx.QueryRow(ctx(), query, args...).Scan(&s)
	}); err != nil {
		t.Fatalf("db string query failed: %v", err)
	}
	return s
}

func dbInt(t *testing.T, m *Manager, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := m.db.Read(ctx(), func(tx storage.Tx) error {
		return tx.QueryRow(ctx(), query, args...).Scan(&n)
	}); err != nil {
		t.Fatalf("db int query failed: %v", err)
	}
	return n
}

func requireCode(t *testing.T, err error, code apperr.Code) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %q, got nil", code)
	}
	e, ok := apperr.From(err)
	if !ok {
		t.Fatalf("expected apperr %q, got %T: %v", code, err, err)
	}
	if e.Code != code {
		t.Fatalf("expected code %q, got %q (%v)", code, e.Code, err)
	}
	return e
}

// inviteAndAccept creates an inactive invited account on behalf of actor,
// invites it, and accepts with password, returning the accepted session and
// the resulting account id.
func inviteAndAccept(t *testing.T, m *Manager, actor AuthContext, username, password string, isAdmin bool, ci ClientInfo) (Session, string) {
	t.Helper()
	acct, err := m.CreateAccount(ctx(), actor, CreateAccountParams{Username: username, IsAdmin: isAdmin, Invite: true})
	if err != nil {
		t.Fatalf("create account %s: %v", username, err)
	}
	inv, err := m.CreateInvitation(ctx(), actor, acct.ID)
	if err != nil {
		t.Fatalf("create invitation %s: %v", username, err)
	}
	sess, err := m.AcceptInvitation(ctx(), inv.Token, password, ci)
	if err != nil {
		t.Fatalf("accept invitation %s: %v", username, err)
	}
	return sess, acct.ID
}

func TestOpenSigningKeyAndDefaults(t *testing.T) {
	m, _, clock := openTestManager(t, Policy{})
	if m.policy.AccessTTL != 15*time.Minute || m.policy.RefreshTTL != 30*24*time.Hour ||
		m.policy.Grace != 30*time.Second || m.policy.InviteTTL != 72*time.Hour ||
		m.policy.PasswordMinLength != 8 || m.policy.PBKDF2Iterations != 600000 ||
		m.policy.Throttle.MaxAttempts != 5 || m.policy.Throttle.Window != 5*time.Minute ||
		m.policy.Throttle.Lockout != 5*time.Minute {
		t.Fatalf("unexpected default policy: %+v", m.policy)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM signing_key`); n != 1 {
		t.Fatalf("expected 1 signing key, got %d", n)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM signing_key WHERE retired_at = 0`); n != 1 {
		t.Fatalf("expected 1 active signing key, got %d", n)
	}
	keyID := dbString(t, m, `SELECT id FROM signing_key WHERE retired_at = 0`)
	secret := dbString(t, m, `SELECT secret FROM signing_key WHERE id = ?`, keyID)
	raw, err := base64.RawStdEncoding.DecodeString(secret)
	if err != nil || len(raw) != 32 {
		t.Fatalf("signing key secret not 32 bytes base64: len=%d err=%v", len(raw), err)
	}
	if m.activeSigningKeyID() != keyID {
		t.Fatalf("active key id mismatch: %q vs %q", m.activeSigningKeyID(), keyID)
	}
	// Re-open on the same DB reuses the active key (no new row).
	m2, err := Open(m.db, testPolicy(), clock.Now)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	if m2.activeSigningKeyID() != keyID {
		t.Fatalf("reopen selected different key %q", m2.activeSigningKeyID())
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM signing_key`); n != 1 {
		t.Fatalf("expected still 1 signing key after reopen, got %d", n)
	}
	// Tokens signed by m verify under m2 (same key material).
	sess := setupAdmin(t, m, testCI())
	if _, err := m2.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, testCI()); err != nil {
		t.Fatalf("token from first manager failed on second: %v", err)
	}
}

func TestSetupAndLogin(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()

	has, err := m.HasAccounts(ctx())
	if err != nil || has {
		t.Fatalf("fresh HasAccounts = %v, %v", has, err)
	}
	if _, err := m.Setup(ctx(), "  ", "password123", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("setup empty username: %v", err)
	}
	if _, err := m.Setup(ctx(), "admin", "short", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("setup short password: %v", err)
	}
	if has, _ := m.HasAccounts(ctx()); has {
		t.Fatal("failed setup created an account")
	}

	sess := setupAdmin(t, m, ci)
	if sess.Account.Username != "admin" || !sess.Account.IsAdmin || !sess.Account.Active || !sess.Account.HasPassword {
		t.Fatalf("unexpected setup account: %+v", sess.Account)
	}
	if sess.Account.Revision != 1 {
		t.Fatalf("expected revision 1, got %d", sess.Account.Revision)
	}
	if sess.DeviceID == "" || sess.AccessToken == "" || sess.RefreshToken == "" {
		t.Fatalf("missing session fields: %+v", sess)
	}
	if !sess.AccessExpiresAt.Equal(testBaseTime.Add(15 * time.Minute)) {
		t.Fatalf("access expiry mismatch: %v", sess.AccessExpiresAt)
	}
	if !sess.RefreshExpiresAt.Equal(testBaseTime.Add(30 * 24 * time.Hour)) {
		t.Fatalf("refresh expiry mismatch: %v", sess.RefreshExpiresAt)
	}
	if has, err := m.HasAccounts(ctx()); err != nil || !has {
		t.Fatalf("HasAccounts after setup = %v, %v", has, err)
	}
	if _, err := m.Setup(ctx(), "other", "password123", ci); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("second setup should conflict: %v", err)
	}

	// Stored password hash is encoded PBKDF2, never plaintext.
	hash := dbString(t, m, `SELECT password_hash FROM account WHERE id = ?`, sess.Account.ID)
	if hash == "password123" || strings.Contains(hash, "password123") {
		t.Fatal("password stored in plaintext")
	}
	if !strings.HasPrefix(hash, "pbkdf2-sha256$500$") {
		t.Fatalf("unexpected hash encoding: %q", hash)
	}
	if !verifyPassword(hash, "password123") || verifyPassword(hash, "wrong") {
		t.Fatal("password hash does not verify correctly")
	}

	// Stored refresh hash is SHA-256 hex of token, not the token plaintext.
	storedRefresh := dbString(t, m, `SELECT refresh_hash FROM session_family WHERE id = ?`,
		authenticate(t, m, sess, ci).FamilyID)
	if storedRefresh == sess.RefreshToken {
		t.Fatal("refresh token stored in plaintext")
	}
	if storedRefresh != sha256Hex(sess.RefreshToken) {
		t.Fatal("refresh hash is not sha256 hex of token")
	}

	// Login normalizes username (trim + lowercase).
	login, err := m.Login(ctx(), "  ADMIN  ", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	if login.Account.ID != sess.Account.ID || login.DeviceID == "" || login.DeviceID == sess.DeviceID {
		t.Fatalf("unexpected login session: %+v", login)
	}
	if _, err := m.Login(ctx(), "admin", "wrongpassword", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong password should be unauthorized: %v", err)
	}
	if _, err := m.Login(ctx(), "nobody", "password123", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("unknown user should be unauthorized: %v", err)
	}

	ac, err := m.Authenticate(ctx(), login.AccessToken, login.DeviceID, ci)
	if err != nil {
		t.Fatalf("authenticate: %v", err)
	}
	if ac.Account.ID != sess.Account.ID || ac.FamilyID == "" {
		t.Fatalf("unexpected auth context: %+v", ac)
	}

	// Token tamper and type confusion.
	parts := strings.Split(login.AccessToken, ".")
	if len(parts) != 3 {
		t.Fatalf("token not 3 segments: %q", login.AccessToken)
	}
	tamperedPayload := parts[0] + "." + flipChar(parts[1]) + "." + parts[2]
	if _, err := m.Authenticate(ctx(), tamperedPayload, login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("tampered payload accepted: %v", err)
	}
	tamperedMac := parts[0] + "." + parts[1] + "." + flipChar(parts[2])
	if _, err := m.Authenticate(ctx(), tamperedMac, login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("tampered mac accepted: %v", err)
	}
	if _, err := m.Authenticate(ctx(), "v2."+parts[1]+"."+parts[2], login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong version accepted: %v", err)
	}
	if _, err := m.Authenticate(ctx(), login.RefreshToken, login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("refresh token accepted as access: %v", err)
	}
	if _, err := m.Refresh(ctx(), login.AccessToken, login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("access token accepted as refresh: %v", err)
	}

	// Access token expiry.
	clock.Advance(15 * time.Minute)
	if _, err := m.Authenticate(ctx(), login.AccessToken, login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("expired access accepted: %v", err)
	}
	// Refresh envelope expiry returns unauthorized without revoking the family.
	clock.Advance(30 * 24 * time.Hour)
	if _, err := m.Refresh(ctx(), login.RefreshToken, login.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("expired refresh accepted: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at = 0`, ac.FamilyID); n != 1 {
		t.Fatal("expired refresh envelope should not revoke the family")
	}
}

func flipChar(s string) string {
	if s == "" {
		return "x"
	}
	b := []byte(s)
	if b[0] == 'A' {
		b[0] = 'B'
	} else {
		b[0] = 'A'
	}
	return string(b)
}

func TestTokenEnvelope(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	p := tokenPayload{
		T: tokenTypeAccess, Kid: m.activeSigningKeyID(), Sub: "acct", Fam: "fam", Dev: "dev",
		Gen: 2, Iat: clock.Now().UnixMilli(), Exp: clock.Now().Add(time.Minute).UnixMilli(),
	}
	tok1, err := m.signToken(p)
	if err != nil {
		t.Fatalf("sign: %v", err)
	}
	tok2, _ := m.signToken(p)
	if tok1 != tok2 {
		t.Fatal("token envelope is not deterministic")
	}
	parts := strings.Split(tok1, ".")
	if len(parts) != 3 || parts[0] != "v1" {
		t.Fatalf("bad envelope: %q", tok1)
	}
	body, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("payload not base64url: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatalf("payload not json: %v", err)
	}
	for _, key := range []string{"t", "kid", "sub", "fam", "dev", "gen", "iat", "exp"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("payload missing field %q: %s", key, body)
		}
	}
	got, err := m.parseToken(tok1, tokenTypeAccess, false)
	if err != nil || got != p {
		t.Fatalf("parse roundtrip failed: %+v, %v", got, err)
	}
	if _, err := m.parseToken(tok1, tokenTypeRefresh, false); !errors.Is(err, errInvalidToken) {
		t.Fatalf("expected type mismatch invalid token, got %v", err)
	}
	// Unknown kid is rejected.
	badKid := p
	badKid.Kid = "unknown"
	badTok, err := m.signToken(badKid)
	if err == nil {
		if _, perr := m.parseToken(badTok, tokenTypeAccess, false); !errors.Is(perr, errInvalidToken) {
			t.Fatalf("unknown kid accepted: %v", perr)
		}
	}
}

func TestRefreshRotationGraceAndReuse(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac1 := authenticate(t, m, s1, ci)

	// Happy rotation 1 -> 2.
	clock.Advance(time.Second)
	s2, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci)
	if err != nil {
		t.Fatalf("refresh: %v", err)
	}
	if s2.RefreshToken == s1.RefreshToken || s2.AccessToken == s1.AccessToken {
		t.Fatal("rotation did not issue new tokens")
	}
	if s2.DeviceID != s1.DeviceID || s2.Account.ID != s1.Account.ID {
		t.Fatalf("rotation changed identity: %+v", s2)
	}
	if s2.RefreshExpiresAt.UnixMilli() != clock.Now().Add(30*24*time.Hour).UnixMilli() {
		t.Fatalf("refresh expiry did not slide: %v", s2.RefreshExpiresAt)
	}
	p2, err := m.parseToken(s2.RefreshToken, tokenTypeRefresh, false)
	if err != nil {
		t.Fatalf("parse rotated token: %v", err)
	}
	if p2.Gen != 2 || p2.Fam != ac1.FamilyID || p2.Sub != s1.Account.ID || p2.Dev != s1.DeviceID {
		t.Fatalf("unexpected rotated payload: %+v", p2)
	}
	if _, err := m.Authenticate(ctx(), s2.AccessToken, s2.DeviceID, ci); err != nil {
		t.Fatalf("rotated access token rejected: %v", err)
	}
	if got := dbString(t, m, `SELECT refresh_hash FROM session_family WHERE id = ?`, ac1.FamilyID); got != sha256Hex(s2.RefreshToken) {
		t.Fatal("stored refresh hash does not match winning token")
	}

	// Grace replay returns the same winning refresh credential (re-derived).
	clock.Advance(5 * time.Second)
	replay, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci)
	if err != nil {
		t.Fatalf("grace replay rejected: %v", err)
	}
	if replay.RefreshToken != s2.RefreshToken {
		t.Fatal("grace replay did not return the winning refresh token")
	}
	if replay.Account.ID != s2.Account.ID || replay.DeviceID != s2.DeviceID {
		t.Fatalf("unexpected replay session: %+v", replay)
	}
	if _, err := m.Authenticate(ctx(), replay.AccessToken, replay.DeviceID, ci); err != nil {
		t.Fatalf("replay access token rejected: %v", err)
	}
	if gen := dbInt(t, m, `SELECT generation FROM session_family WHERE id = ?`, ac1.FamilyID); gen != 2 {
		t.Fatalf("grace replay changed generation: %d", gen)
	}
	// Replay again within grace still works and is stable.
	replay2, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci)
	if err != nil || replay2.RefreshToken != s2.RefreshToken {
		t.Fatalf("second grace replay failed: %v", err)
	}

	// After grace, replaying the old generation revokes the family.
	clock.Advance(26 * time.Second) // total 32s since rotation; grace is 30s
	if _, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("post-grace replay should be unauthorized: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac1.FamilyID); n != 1 {
		t.Fatal("post-grace replay did not revoke family")
	}
	if _, err := m.Refresh(ctx(), s2.RefreshToken, s2.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("winning token should be revoked after family revocation: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s2.AccessToken, s2.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("access token should be rejected after family revocation: %v", err)
	}
}

func TestRefreshOldGenerationAndHashMismatch(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()

	// Older-than-previous generation within grace revokes the family.
	s1 := setupAdmin(t, m, ci)
	s2, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci)
	if err != nil {
		t.Fatalf("rotate 1->2: %v", err)
	}
	clock.Advance(time.Second)
	s3, err := m.Refresh(ctx(), s2.RefreshToken, s2.DeviceID, ci)
	if err != nil {
		t.Fatalf("rotate 2->3: %v", err)
	}
	ac := authenticate(t, m, s3, ci)
	if _, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("gen-1 reuse should be unauthorized: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac.FamilyID); n != 1 {
		t.Fatal("old generation reuse did not revoke family")
	}
	if _, err := m.Refresh(ctx(), s3.RefreshToken, s3.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("current token should be revoked after reuse: %v", err)
	}

	// Current generation with a mismatched hash (same-key signed but different
	// payload) revokes the family.
	s4, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	ac4 := authenticate(t, m, s4, ci)
	p, err := m.parseToken(s4.RefreshToken, tokenTypeRefresh, false)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	forged := p
	forged.Exp += 1000
	forgedToken, err := m.signToken(forged)
	if err != nil {
		t.Fatalf("sign forged: %v", err)
	}
	if _, err := m.Refresh(ctx(), forgedToken, s4.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("hash mismatch should be unauthorized: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac4.FamilyID); n != 1 {
		t.Fatal("hash mismatch did not revoke family")
	}

	// Payload subject mismatch (valid signature, wrong user) revokes the family.
	s5, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	ac5 := authenticate(t, m, s5, ci)
	p5, _ := m.parseToken(s5.RefreshToken, tokenTypeRefresh, false)
	wrongUser := p5
	wrongUser.Sub = "another-account"
	wrongUserToken, err := m.signToken(wrongUser)
	if err != nil {
		t.Fatalf("sign wrong user: %v", err)
	}
	if _, err := m.Refresh(ctx(), wrongUserToken, s5.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong subject should be unauthorized: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac5.FamilyID); n != 1 {
		t.Fatal("subject mismatch did not revoke family")
	}
}

func TestRefreshDeviceBinding(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	s := setupAdmin(t, m, ci)
	ac := authenticate(t, m, s, ci)

	// Missing device cookie on live access is a mismatch (forbidden) but does
	// not revoke; wrong device also forbidden.
	if _, err := m.Authenticate(ctx(), s.AccessToken, "", ci); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("missing device on access should be forbidden: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s.AccessToken, "wrong-device", ci); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("wrong device on access should be forbidden: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at = 0`, ac.FamilyID); n != 1 {
		t.Fatal("access device mismatch should not revoke family")
	}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, ci); err != nil {
		t.Fatalf("correct device rejected: %v", err)
	}

	// Refresh with wrong device revokes the family and forbids.
	if _, err := m.Refresh(ctx(), s.RefreshToken, "wrong-device", ci); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("wrong device on refresh should be forbidden: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac.FamilyID); n != 1 {
		t.Fatal("refresh device mismatch did not revoke family")
	}
	if _, err := m.Refresh(ctx(), s.RefreshToken, s.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("revoked family refresh should be unauthorized: %v", err)
	}

	// Refresh with missing device cookie on a bound family revokes + forbids.
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)
	if _, err := m.Refresh(ctx(), s2.RefreshToken, "", ci); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("missing device on refresh should be forbidden: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac2.FamilyID); n != 1 {
		t.Fatal("missing device on refresh did not revoke family")
	}

	// Old token with empty dev on a device-bound family is a mismatch.
	s3, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	ac3 := authenticate(t, m, s3, ci)
	p, _ := m.parseToken(s3.RefreshToken, tokenTypeRefresh, false)
	emptyDev := p
	emptyDev.Dev = ""
	emptyDevToken, err := m.signToken(emptyDev)
	if err != nil {
		t.Fatalf("sign empty dev: %v", err)
	}
	if _, err := m.Refresh(ctx(), emptyDevToken, s3.DeviceID, ci); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("empty device payload should be forbidden: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac3.FamilyID); n != 1 {
		t.Fatal("empty device payload did not revoke family")
	}
}

func TestLogout(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s := setupAdmin(t, m, ci)
	ac := authenticate(t, m, s, ci)

	if err := m.Logout(ctx(), s.RefreshToken, false); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac.FamilyID); n != 1 {
		t.Fatal("logout did not revoke family")
	}
	if _, err := m.Refresh(ctx(), s.RefreshToken, s.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("refresh after logout should be unauthorized: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("access after logout should be unauthorized: %v", err)
	}
	// Idempotent and tolerant of garbage/expired tokens.
	if err := m.Logout(ctx(), s.RefreshToken, false); err != nil {
		t.Fatalf("second logout: %v", err)
	}
	if err := m.Logout(ctx(), "not-a-token", false); err != nil {
		t.Fatalf("garbage logout: %v", err)
	}
	if err := m.Logout(ctx(), "", false); err != nil {
		t.Fatalf("empty logout: %v", err)
	}

	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)
	clock.Advance(31 * 24 * time.Hour) // past refresh TTL
	if err := m.Logout(ctx(), s2.RefreshToken, false); err != nil {
		t.Fatalf("expired logout: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac2.FamilyID); n != 1 {
		t.Fatal("expired logout did not revoke family")
	}
}

func TestStepUpSignalDrift(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := ClientInfo{IP: "10.0.0.5", UserAgent: "Browser/1.0"}
	s := setupAdmin(t, m, ci)

	// Same /24 and same UA: fine.
	farIP := ClientInfo{IP: "10.0.0.99", UserAgent: "Browser/1.0"}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, farIP); err != nil {
		t.Fatalf("same prefix should authenticate: %v", err)
	}
	// Different /24: step-up required.
	otherIP := ClientInfo{IP: "10.0.1.5", UserAgent: "Browser/1.0"}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, otherIP); !apperr.Is(err, apperr.CodeStepUpRequired) {
		t.Fatalf("ip drift should require step-up: %v", err)
	}
	// Different UA: step-up required.
	otherUA := ClientInfo{IP: "10.0.0.5", UserAgent: "Browser/2.0"}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, otherUA); !apperr.Is(err, apperr.CodeStepUpRequired) {
		t.Fatalf("ua drift should require step-up: %v", err)
	}
	// Step-up still requires a valid session identity.
	if err := m.StepUp(ctx(), AuthContext{}, "password123", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("empty auth context step-up: %v", err)
	}
	// Wrong password does not rebind.
	ac, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, ci)
	if err != nil {
		t.Fatalf("authenticate: %v", err)
	}
	if err := m.StepUp(ctx(), ac, "wrong-password", otherIP); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong password step-up should be unauthorized: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, otherIP); !apperr.Is(err, apperr.CodeStepUpRequired) {
		t.Fatalf("failed step-up should not rebind: %v", err)
	}
	// ResolveSession reports drift as a flag on a valid session, while hard
	// credential failures (device mismatch) still error.
	resolved, stepUpRequired, err := m.ResolveSession(ctx(), s.AccessToken, s.DeviceID, otherIP)
	if err != nil || !stepUpRequired {
		t.Fatalf("ResolveSession drift = (%+v, %v, %v), want identity + stepUpRequired", resolved, stepUpRequired, err)
	}
	if resolved.Account.ID != ac.Account.ID || resolved.FamilyID != ac.FamilyID {
		t.Fatalf("ResolveSession identity = %+v, want %+v", resolved, ac)
	}
	if resolved, stepUpRequired, err := m.ResolveSession(ctx(), s.AccessToken, s.DeviceID, ci); err != nil || stepUpRequired {
		t.Fatalf("ResolveSession bound signals = (%+v, %v, %v), want identity + no step-up", resolved, stepUpRequired, err)
	}
	if _, _, err := m.ResolveSession(ctx(), s.AccessToken, "wrong-device", ci); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("ResolveSession device mismatch = %v, want forbidden", err)
	}
	// Correct password rebinds to current signals.
	reboundCI := ClientInfo{IP: "10.0.9.7", UserAgent: "Browser/2.0"}
	if err := m.StepUp(ctx(), ac, "password123", reboundCI); err != nil {
		t.Fatalf("step-up: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND stepup_at > 0`, ac.FamilyID); n != 1 {
		t.Fatal("stepup_at not recorded")
	}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, reboundCI); err != nil {
		t.Fatalf("rebound signals should authenticate: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s.AccessToken, s.DeviceID, ci); !apperr.Is(err, apperr.CodeStepUpRequired) {
		t.Fatalf("old signals should now drift: %v", err)
	}

	// IPv6 prefix is /48.
	m2, _, _ := openTestManager(t, testPolicy())
	ci6 := ClientInfo{IP: "2001:db8:1:2::1", UserAgent: "v6"}
	s6 := setupAdmin(t, m2, ci6)
	if _, err := m2.Authenticate(ctx(), s6.AccessToken, s6.DeviceID, ClientInfo{IP: "2001:db8:1:ffff::99", UserAgent: "v6"}); err != nil {
		t.Fatalf("same /48 should authenticate: %v", err)
	}
	if _, err := m2.Authenticate(ctx(), s6.AccessToken, s6.DeviceID, ClientInfo{IP: "2001:db8:2::1", UserAgent: "v6"}); !apperr.Is(err, apperr.CodeStepUpRequired) {
		t.Fatalf("different /48 should require step-up: %v", err)
	}
}

func TestChangePassword(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac := authenticate(t, m, s1, ci)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)

	if err := m.ChangePassword(ctx(), ac, "wrong-current", "newpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong current should be unauthorized: %v", err)
	}
	if err := m.ChangePassword(ctx(), ac, "password123", "short", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short next should be validation: %v", err)
	}
	if err := m.ChangePassword(ctx(), ac, "password123", "newpassword1", ci); err != nil {
		t.Fatalf("change password: %v", err)
	}
	// All families of the account are revoked in the same transaction.
	for _, fam := range []AuthContext{ac, ac2} {
		if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, fam.FamilyID); n != 1 {
			t.Fatalf("family %s not revoked on password change", fam.FamilyID)
		}
	}
	if _, err := m.Authenticate(ctx(), s1.AccessToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("session 1 survived password change: %v", err)
	}
	if _, err := m.Refresh(ctx(), s2.RefreshToken, s2.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("session 2 survived password change: %v", err)
	}
	if _, err := m.Login(ctx(), "admin", "password123", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("old password still works: %v", err)
	}
	if _, err := m.Login(ctx(), "admin", "newpassword1", ci); err != nil {
		t.Fatalf("new password login failed: %v", err)
	}
	hash := dbString(t, m, `SELECT password_hash FROM account WHERE id = ?`, s1.Account.ID)
	if hash == "newpassword1" || !verifyPassword(hash, "newpassword1") {
		t.Fatal("new password hash not stored correctly")
	}
}

func TestAdminAccountRules(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	sAdmin := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, sAdmin, ci)

	// Invite creates an inactive passwordless row; active creation requires a
	// password; actor_password is rejected when the actor has a password.
	bob, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "  BoB ", Invite: true})
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	if bob.Username != "bob" || bob.IsAdmin || bob.Active || bob.HasPassword || bob.Revision != 1 {
		t.Fatalf("unexpected invited account: %+v", bob)
	}
	if _, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "BOB", Invite: true}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate username should conflict: %v", err)
	}
	if _, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "", Invite: true}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty username should validate: %v", err)
	}
	if _, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "nopass"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("active account without password should validate: %v", err)
	}
	if _, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "shortpass", Password: "short"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short active password should validate: %v", err)
	}
	if _, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "invitewithpass", Invite: true, Password: "whatever1"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invite with password should validate: %v", err)
	}
	if _, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "actorextra", Invite: true, ActorPassword: "whatever1"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("actor_password with passworded actor should validate: %v", err)
	}
	active, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "active", Password: "activepass1"})
	if err != nil {
		t.Fatalf("create active account: %v", err)
	}
	if !active.Active || !active.HasPassword || active.IsAdmin {
		t.Fatalf("unexpected active account: %+v", active)
	}

	// Non-admin actor cannot update or delete accounts.
	carolSess, carolID := inviteAndAccept(t, m, adminAc, "carol", "carolpass1", false, ci)
	carolAc := authenticate(t, m, carolSess, ci)
	if _, err := m.UpdateAccount(ctx(), carolAc, bob.ID, bob.Revision, AccountPatch{IsAdmin: ptrBool(true)}); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("non-admin update should be forbidden: %v", err)
	}
	if err := m.DeleteAccount(ctx(), carolAc, bob.ID, bob.Revision); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("non-admin delete should be forbidden: %v", err)
	}

	// Update with CAS + nullable patch.
	newname := "Robert"
	updated, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bob.Revision, AccountPatch{Username: &newname})
	if err != nil {
		t.Fatalf("update bob: %v", err)
	}
	if updated.Username != "robert" || updated.IsAdmin || updated.Revision != 2 {
		t.Fatalf("unexpected updated account: %+v", updated)
	}
	// Stale revision conflicts with current account in details.
	_, err = m.UpdateAccount(ctx(), adminAc, bob.ID, 1, AccountPatch{Active: ptrBool(false)})
	e := requireCode(t, err, apperr.CodeConflict)
	cur, ok := e.Details["current"].(Account)
	if !ok || cur.ID != bob.ID || cur.Revision != 2 {
		t.Fatalf("conflict missing current account: %+v", e.Details)
	}
	// Duplicate username on update conflicts.
	if _, err := m.UpdateAccount(ctx(), adminAc, bob.ID, updated.Revision, AccountPatch{Username: ptrString("carol")}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("duplicate username update should conflict: %v", err)
	}
	// Bad input validation.
	if _, err := m.UpdateAccount(ctx(), adminAc, bob.ID, updated.Revision, AccountPatch{Password: ptrString("short")}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short admin password should validate: %v", err)
	}
	if _, err := m.UpdateAccount(ctx(), adminAc, "missing", 1, AccountPatch{Active: ptrBool(false)}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing account should not be found: %v", err)
	}

	// Self guards: self demote, self deactivate, self delete are rejected.
	if _, err := m.UpdateAccount(ctx(), adminAc, sAdmin.Account.ID, sAdmin.Account.Revision, AccountPatch{IsAdmin: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("self demote should conflict: %v", err)
	}
	if _, err := m.UpdateAccount(ctx(), adminAc, sAdmin.Account.ID, sAdmin.Account.Revision, AccountPatch{Active: ptrBool(false)}); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("self deactivate should conflict: %v", err)
	}
	if err := m.DeleteAccount(ctx(), adminAc, sAdmin.Account.ID, sAdmin.Account.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("self delete should conflict: %v", err)
	}
	// Password reset revokes families; activation requires a password.
	bobNow, err := m.UpdateAccount(ctx(), adminAc, bob.ID, updated.Revision, AccountPatch{Password: ptrString("bobpassword1"), Username: nil, IsAdmin: ptrBool(false)})
	if err != nil {
		t.Fatalf("reset bob password: %v", err)
	}
	if !bobNow.HasPassword || bobNow.Active || bobNow.Revision != 3 {
		t.Fatalf("unexpected bob after password reset: %+v", bobNow)
	}
	bobOn, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bobNow.Revision, AccountPatch{Active: ptrBool(true)})
	if err != nil || !bobOn.Active || bobOn.Revision != 4 {
		t.Fatalf("activate bob = %+v, %v", bobOn, err)
	}
	bobSess, err := m.Login(ctx(), "robert", "bobpassword1", ci)
	if err != nil {
		t.Fatalf("login bob: %v", err)
	}
	// Deactivation revokes families and blocks login.
	bobAc := authenticate(t, m, bobSess, ci)
	bobOff, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bobOn.Revision, AccountPatch{Active: ptrBool(false)})
	if err != nil {
		t.Fatalf("deactivate bob: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, bobAc.FamilyID); n != 1 {
		t.Fatal("deactivation did not revoke bob's families")
	}
	if _, err := m.Authenticate(ctx(), bobSess.AccessToken, bobSess.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("deactivated account access should be rejected: %v", err)
	}
	if _, err := m.Login(ctx(), "robert", "bobpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("deactivated account login should be unauthorized: %v", err)
	}
	// Reactivate.
	bobOn2, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bobOff.Revision, AccountPatch{Active: ptrBool(true)})
	if err != nil || !bobOn2.Active {
		t.Fatalf("reactivate bob = %+v, %v", bobOn2, err)
	}

	// Pending invitation is dropped by admin password reset.
	erin, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "erin", Invite: true})
	if err != nil {
		t.Fatalf("create erin: %v", err)
	}
	erinInv, err := m.CreateInvitation(ctx(), adminAc, erin.ID)
	if err != nil {
		t.Fatalf("invite erin: %v", err)
	}
	erinSet, err := m.UpdateAccount(ctx(), adminAc, erin.ID, erin.Revision, AccountPatch{Password: ptrString("erinpassword")})
	if err != nil {
		t.Fatalf("set erin password: %v", err)
	}
	if !erinSet.HasPassword {
		t.Fatal("admin-set password not reflected in account")
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE account_id = ? AND accepted_at = 0`, erin.ID); n != 0 {
		t.Fatal("password reset did not drop pending invitations")
	}
	if _, err := m.AcceptInvitation(ctx(), erinInv.Token, "erinpassword", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("dropped invitation should be invalid: %v", err)
	}

	// Second active admin allows demoting the first.
	robert2, err := m.Login(ctx(), "robert", "bobpassword1", ci)
	if err != nil {
		t.Fatalf("login robert: %v", err)
	}
	promoted, err := m.UpdateAccount(ctx(), adminAc, bob.ID, bobOn2.Revision, AccountPatch{IsAdmin: ptrBool(true)})
	if err != nil {
		t.Fatalf("promote robert: %v", err)
	}
	if !promoted.IsAdmin {
		t.Fatal("promote did not set admin")
	}
	robertAc := authenticate(t, m, robert2, ci)
	demoted, err := m.UpdateAccount(ctx(), robertAc, sAdmin.Account.ID, sAdmin.Account.Revision, AccountPatch{IsAdmin: ptrBool(false)})
	if err != nil {
		t.Fatalf("demote original admin with second admin: %v", err)
	}
	if demoted.IsAdmin {
		t.Fatal("original admin was not demoted")
	}
	// Now robert is the last active admin; self delete is rejected.
	lastRev := dbInt(t, m, `SELECT revision FROM account WHERE id = ?`, bob.ID)
	if err := m.DeleteAccount(ctx(), robertAc, bob.ID, lastRev); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("deleting last admin should conflict: %v", err)
	}

	// Delete erin (non-admin) with CAS; cascade rows.
	erinRev := dbInt(t, m, `SELECT revision FROM account WHERE id = ?`, erin.ID)
	if err := m.DeleteAccount(ctx(), robertAc, erin.ID, erinRev-1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale delete should conflict: %v", err)
	}
	if err := m.DeleteAccount(ctx(), robertAc, erin.ID, erinRev); err != nil {
		t.Fatalf("delete erin: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE account_id = ?`, erin.ID); n != 0 {
		t.Fatal("delete did not cascade invitations")
	}
	if err := m.DeleteAccount(ctx(), robertAc, erin.ID, erinRev); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleting missing account should be not found: %v", err)
	}

	// ListAccounts returns all current accounts.
	list, err := m.ListAccounts(ctx())
	if err != nil {
		t.Fatalf("list accounts: %v", err)
	}
	foundCarols := 0
	for _, a := range list {
		if a.ID == carolID {
			foundCarols++
		}
	}
	if foundCarols != 1 || len(list) < 2 {
		t.Fatalf("unexpected account list: %+v", list)
	}
}

func TestInvitations(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()

	// Passwordless acting admin cannot create invitations.
	mPwless, _, _ := openTestManager(t, testPolicy())
	pwlessSess, err := mPwless.Setup(ctx(), "local", "", ci)
	if err != nil {
		t.Fatalf("passwordless setup: %v", err)
	}
	pwlessAc := authenticate(t, mPwless, pwlessSess, ci)
	if _, err := mPwless.CreateInvitation(ctx(), pwlessAc, pwlessSess.Account.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("invite by passwordless admin = %v, want conflict", err)
	}

	adminSess := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, adminSess, ci)
	if _, err := m.CreateInvitation(ctx(), adminAc, "missing"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("invite missing account: %v", err)
	}
	// Active or passworded accounts cannot be invited.
	if _, err := m.CreateInvitation(ctx(), adminAc, adminSess.Account.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("invite account with password should conflict: %v", err)
	}
	activePwless, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "activepwless", Invite: true})
	if err != nil {
		t.Fatalf("create activepwless: %v", err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `UPDATE account SET active = 1 WHERE id = ?`, activePwless.ID)
		return err
	}); err != nil {
		t.Fatalf("activate passwordless account: %v", err)
	}
	if _, err := m.CreateInvitation(ctx(), adminAc, activePwless.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("invite active passwordless account should conflict: %v", err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `DELETE FROM account WHERE id = ?`, activePwless.ID)
		return err
	}); err != nil {
		t.Fatalf("cleanup activepwless: %v", err)
	}

	acct, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "bob", Invite: true})
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	if acct.Active || acct.HasPassword {
		t.Fatalf("invited account should be inactive passwordless: %+v", acct)
	}
	inv1, err := m.CreateInvitation(ctx(), adminAc, acct.ID)
	if err != nil {
		t.Fatalf("invite bob: %v", err)
	}
	if inv1.Token == "" || inv1.AccountID != acct.ID || inv1.ID == "" {
		t.Fatalf("bad invitation: %+v", inv1)
	}
	if inv1.ExpiresAt != testBaseTime.Add(72*time.Hour).UnixMilli() {
		t.Fatalf("invitation ttl mismatch: %d", inv1.ExpiresAt)
	}
	storedHash := dbString(t, m, `SELECT token_hash FROM invitation WHERE id = ?`, inv1.ID)
	if storedHash != sha256Hex(inv1.Token) || storedHash == inv1.Token {
		t.Fatal("invitation token hash not stored as sha256 hex")
	}
	if strings.Contains(storedHash, inv1.Token) {
		t.Fatal("raw invitation token stored")
	}

	// Creating another invitation replaces the prior pending one.
	inv2, err := m.CreateInvitation(ctx(), adminAc, acct.ID)
	if err != nil {
		t.Fatalf("second invite: %v", err)
	}
	if inv2.Token == inv1.Token {
		t.Fatal("replacement invitation reused token")
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE account_id = ? AND accepted_at = 0`, acct.ID); n != 1 {
		t.Fatalf("expected one pending invitation, got %d", n)
	}
	if _, err := m.AcceptInvitation(ctx(), inv1.Token, "bobpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("replaced invitation should be invalid: %v", err)
	}
	if _, err := m.AcceptInvitation(ctx(), "bogus-token", "bobpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("bogus token should be unauthorized: %v", err)
	}
	if _, err := m.AcceptInvitation(ctx(), inv2.Token, "short", ci); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("short password should validate: %v", err)
	}

	// Expiry: advance past TTL and reject.
	clock.Advance(72*time.Hour + time.Millisecond)
	if _, err := m.AcceptInvitation(ctx(), inv2.Token, "bobpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("expired invitation should be unauthorized: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE id = ? AND accepted_at = 0`, inv2.ID); n != 1 {
		t.Fatal("expired invitation should not be consumed")
	}

	// Fresh invitation accepted atomically: sets password and activates.
	inv3, err := m.CreateInvitation(ctx(), adminAc, acct.ID)
	if err != nil {
		t.Fatalf("third invite: %v", err)
	}
	sess, err := m.AcceptInvitation(ctx(), inv3.Token, "bobpassword1", ci)
	if err != nil {
		t.Fatalf("accept invitation: %v", err)
	}
	if sess.Account.ID != acct.ID || !sess.Account.HasPassword || !sess.Account.Active || sess.DeviceID == "" {
		t.Fatalf("unexpected accepted session: %+v", sess)
	}
	if sess.Account.Username != "bob" || sess.Account.IsAdmin {
		t.Fatalf("invitation changed account identity/admin: %+v", sess.Account)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE id = ? AND accepted_at <> 0`, inv3.ID); n != 1 {
		t.Fatal("invitation not marked accepted")
	}
	// Replay rejected.
	if _, err := m.AcceptInvitation(ctx(), inv3.Token, "otherpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("replayed invitation should be unauthorized: %v", err)
	}
	// Accepted password logs in; returned session authenticates.
	if _, err := m.Login(ctx(), "bob", "bobpassword1", ci); err != nil {
		t.Fatalf("login accepted account: %v", err)
	}
	if _, err := m.Authenticate(ctx(), sess.AccessToken, sess.DeviceID, ci); err != nil {
		t.Fatalf("accepted session failed authenticate: %v", err)
	}

	// Invited inactive account accepts and activates; another active
	// passwordless account blocks activation as a safety guard.
	carol, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "carol", Invite: true})
	if err != nil {
		t.Fatalf("create carol: %v", err)
	}
	carolInv, err := m.CreateInvitation(ctx(), adminAc, carol.ID)
	if err != nil {
		t.Fatalf("invite carol: %v", err)
	}
	dave, err := m.CreateAccount(ctx(), adminAc, CreateAccountParams{Username: "dave", Invite: true})
	if err != nil {
		t.Fatalf("create dave: %v", err)
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `UPDATE account SET active = 1 WHERE id = ?`, dave.ID)
		return err
	}); err != nil {
		t.Fatalf("force dave active passwordless: %v", err)
	}
	if _, err := m.AcceptInvitation(ctx(), carolInv.Token, "carolpassword", ci); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("accept with another active passwordless account = %v, want conflict", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM invitation WHERE id = ? AND accepted_at = 0`, carolInv.ID); n != 1 {
		t.Fatal("conflicting acceptance consumed invitation")
	}
	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `UPDATE account SET active = 0 WHERE id = ?`, dave.ID)
		return err
	}); err != nil {
		t.Fatalf("deactivate dave: %v", err)
	}
	acceptedCarol, err := m.AcceptInvitation(ctx(), carolInv.Token, "carolpassword", ci)
	if err != nil || !acceptedCarol.Account.Active || !acceptedCarol.Account.HasPassword {
		t.Fatalf("carol acceptance = %+v, %v", acceptedCarol.Account, err)
	}

	// Invitation record surviving for an account that already has a password
	// (defensive guard) conflicts.
	dupToken := "duplicate-invite-token"
	nowMs := clock.Now().UnixMilli()
	err = m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(),
			`INSERT INTO invitation (id, account_id, token_hash, expires_at, accepted_at, created_at, updated_at, revision) VALUES (?,?,?,?,0,?,?,1)`,
			"dup-inv", acct.ID, sha256Hex(dupToken), nowMs+int64(time.Hour/time.Millisecond), nowMs, nowMs)
		return err
	})
	if err != nil {
		t.Fatalf("insert duplicate invitation: %v", err)
	}
	if _, err := m.AcceptInvitation(ctx(), dupToken, "anotherpassword", ci); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("accept for passworded account should conflict: %v", err)
	}
}

func TestThrottle(t *testing.T) {
	policy := testPolicy()
	policy.Throttle = ThrottlePolicy{MaxAttempts: 3, Window: time.Minute, Lockout: 2 * time.Minute}
	m, _, clock := openTestManager(t, policy)
	ci := testCI()
	s := setupAdmin(t, m, ci)

	// Login keyed by normalized username+ip.
	for i := 0; i < 3; i++ {
		if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	_, err := m.Login(ctx(), "admin", "password123", ci)
	e := requireCode(t, err, apperr.CodeThrottled)
	retry, ok := e.Details["retry_after"].(int)
	if !ok || retry != 120 {
		t.Fatalf("expected retry_after 120, got %#v", e.Details["retry_after"])
	}
	// Different IP is a separate key.
	otherCI := ClientInfo{IP: "192.168.2.10", UserAgent: ci.UserAgent}
	if _, err := m.Login(ctx(), "admin", "password123", otherCI); err != nil {
		t.Fatalf("other ip should not be throttled: %v", err)
	}
	// Lockout expires; success resets the counter.
	clock.Advance(2*time.Minute + time.Second)
	if _, err := m.Login(ctx(), "admin", "password123", ci); err != nil {
		t.Fatalf("after lockout login failed: %v", err)
	}
	for i := 0; i < 2; i++ {
		if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	if _, err := m.Login(ctx(), "admin", "password123", ci); err != nil {
		t.Fatalf("2 failures then success should pass: %v", err)
	}
	// 2 failures after reset still below threshold.
	for i := 0; i < 2; i++ {
		if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	if _, err := m.Login(ctx(), "admin", "password123", ci); err != nil {
		t.Fatalf("counter should have been reset by success: %v", err)
	}
	// Window expiry resets accumulated failures without a lockout.
	for i := 0; i < 2; i++ {
		if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("failure %d: %v", i, err)
		}
	}
	clock.Advance(time.Minute + time.Second)
	if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("failure after window: %v", err)
	}
	if _, err := m.Login(ctx(), "admin", "password123", ci); err != nil {
		t.Fatalf("window expiry should reset attempts: %v", err)
	}

	// Step-up shares the mechanism under a distinct action key.
	ac := authenticate(t, m, s, ci)
	for i := 0; i < 3; i++ {
		if err := m.StepUp(ctx(), ac, "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("step-up failure %d: %v", i, err)
		}
	}
	if err := m.StepUp(ctx(), ac, "password123", ci); !apperr.Is(err, apperr.CodeThrottled) {
		t.Fatalf("step-up should be throttled: %v", err)
	}
	clock.Advance(2*time.Minute + time.Second)
	if err := m.StepUp(ctx(), ac, "password123", ci); err != nil {
		t.Fatalf("step-up after lockout failed: %v", err)
	}

	// Change-password is throttled by account+ip.
	for i := 0; i < 3; i++ {
		if err := m.ChangePassword(ctx(), ac, "wrong-password", "newpassword1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("change-password failure %d: %v", i, err)
		}
	}
	if err := m.ChangePassword(ctx(), ac, "password123", "newpassword1", ci); !apperr.Is(err, apperr.CodeThrottled) {
		t.Fatalf("change-password should be throttled: %v", err)
	}
	// A different client IP is a distinct throttle key and is not blocked.
	otherIP := ci
	otherIP.IP = "10.0.0.55"
	if err := m.ChangePassword(ctx(), ac, "password123", "newpassword1", otherIP); err != nil {
		t.Fatalf("change-password from different ip should not share lockout: %v", err)
	}
	clock.Advance(2*time.Minute + time.Second)

	// Invitation acceptance is throttled keyed by account+ip.
	acct, err := m.CreateAccount(ctx(), ac, CreateAccountParams{Username: "invitee", Invite: true})
	if err != nil {
		t.Fatalf("create invitee: %v", err)
	}
	inv, err := m.CreateInvitation(ctx(), ac, acct.ID)
	if err != nil {
		t.Fatalf("invite: %v", err)
	}
	for i := 0; i < 3; i++ {
		if _, err := m.AcceptInvitation(ctx(), inv.Token, "x", ci); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("accept failure %d: %v", i, err)
		}
	}
	if _, err := m.AcceptInvitation(ctx(), inv.Token, "inviteepass1", ci); !apperr.Is(err, apperr.CodeThrottled) {
		t.Fatalf("accept should be throttled: %v", err)
	}
	// Spin up a fresh account whose acceptance is not locked yet -> after
	// advancing, the original invitation works.
	clock.Advance(2*time.Minute + time.Second)
	if _, err := m.AcceptInvitation(ctx(), inv.Token, "inviteepass1", ci); err != nil {
		t.Fatalf("accept after lockout failed: %v", err)
	}

	// Unknown invitation tokens are throttled by token hash prefix+ip.
	for i := 0; i < 3; i++ {
		if _, err := m.AcceptInvitation(ctx(), "bogus-token", "whatever1", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
			t.Fatalf("bogus accept %d: %v", i, err)
		}
	}
	if _, err := m.AcceptInvitation(ctx(), "bogus-token", "whatever1", ci); !apperr.Is(err, apperr.CodeThrottled) {
		t.Fatalf("bogus token attempts should be throttled: %v", err)
	}
}

func TestPasswordHashing(t *testing.T) {
	h1, err := hashPassword("correct horse", 100)
	if err != nil {
		t.Fatalf("hash: %v", err)
	}
	if strings.Contains(h1, "correct horse") {
		t.Fatal("hash contains plaintext password")
	}
	parts := strings.Split(h1, "$")
	if len(parts) != 4 || parts[0] != "pbkdf2-sha256" || parts[1] != "100" {
		t.Fatalf("bad encoding: %q", h1)
	}
	if !verifyPassword(h1, "correct horse") {
		t.Fatal("verify failed for correct password")
	}
	if verifyPassword(h1, "wrong horse") {
		t.Fatal("verify succeeded for wrong password")
	}
	h2, err := hashPassword("correct horse", 100)
	if err != nil {
		t.Fatalf("hash 2: %v", err)
	}
	if h1 == h2 {
		t.Fatal("salts are not random")
	}
	for _, bad := range []string{
		"",
		"plaintext",
		"pbkdf2-sha256$100$onlythree",
		"other-scheme$100$c2FsdA$aGFzaA",
		"pbkdf2-sha256$0$c2FsdA$aGFzaA",
		"pbkdf2-sha256$abc$c2FsdA$aGFzaA",
		"pbkdf2-sha256$100$!!!$aGFzaA",
		"pbkdf2-sha256$100$$aGFzaA",
	} {
		if verifyPassword(bad, "x") {
			t.Fatalf("malformed hash verified: %q", bad)
		}
	}
}

func TestIPPrefix(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"", ""},
		{"192.168.1.10", "192.168.1.0/24"},
		{"192.168.1.10:8080", "192.168.1.0/24"},
		{"2001:db8:1:2::1", "2001:db8:1::/48"},
		{"::ffff:10.1.2.3", "10.1.2.0/24"},
	}
	for _, c := range cases {
		if got := ipPrefix(c.in); got != c.want {
			t.Errorf("ipPrefix(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func ptrBool(b bool) *bool       { return &b }
func ptrString(s string) *string { return &s }
