package auth

import (
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

func listAudit(t *testing.T, m *Manager, accountID string, limit int) []AuditEvent {
	t.Helper()
	events, err := m.ListAudit(ctx(), accountID, limit)
	if err != nil {
		t.Fatalf("list audit (%q, %d): %v", accountID, limit, err)
	}
	return events
}

func TestListSessionsMetadataAndCurrent(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac1 := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s2: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)

	clock.Advance(time.Second)
	s3, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s3: %v", err)
	}
	ac3 := authenticate(t, m, s3, ci)

	if _, err := m.ListSessions(ctx(), AuthContext{}); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("missing session list should be unauthorized: %v", err)
	}

	sessions, err := m.ListSessions(ctx(), ac1)
	if err != nil {
		t.Fatalf("list sessions: %v", err)
	}
	if len(sessions) != 3 {
		t.Fatalf("expected 3 sessions, got %d: %+v", len(sessions), sessions)
	}
	// Sorted created_at desc: newest login first.
	wantOrder := []string{ac3.FamilyID, ac2.FamilyID, ac1.FamilyID}
	for i, want := range wantOrder {
		if sessions[i].ID != want {
			t.Fatalf("session %d id = %q, want %q", i, sessions[i].ID, want)
		}
	}
	byID := map[string]SessionInfo{}
	for _, s := range sessions {
		byID[s.ID] = s
	}
	base := testBaseTime.UnixMilli()
	cur := byID[ac1.FamilyID]
	if !cur.Current {
		t.Fatal("current family not marked Current")
	}
	if byID[ac2.FamilyID].Current || byID[ac3.FamilyID].Current {
		t.Fatal("non-current family marked Current")
	}
	if cur.ID != ac1.FamilyID || cur.DeviceID != s1.DeviceID || cur.SigningKeyID != m.activeSigningKeyID() {
		t.Fatalf("unexpected identity metadata: %+v", cur)
	}
	if cur.Generation != 1 {
		t.Fatalf("generation = %d, want 1", cur.Generation)
	}
	if cur.BoundUserAgentHash != sha256Hex(ci.UserAgent) || cur.BoundUserAgentHash == ci.UserAgent {
		t.Fatalf("bound UA must expose stored hash only: %q", cur.BoundUserAgentHash)
	}
	if cur.BoundIPPrefix != ipPrefix(ci.IP) || cur.BoundIPPrefix == ci.IP {
		t.Fatalf("bound IP must expose stored prefix only: %q", cur.BoundIPPrefix)
	}
	if cur.IssuedAt != base || cur.StepUpAt != base || cur.CreatedAt != base || cur.UpdatedAt != base {
		t.Fatalf("unexpected timestamps: %+v", cur)
	}
	if cur.ExpiresAt != testBaseTime.Add(30*24*time.Hour).UnixMilli() {
		t.Fatalf("expires_at = %d", cur.ExpiresAt)
	}
	if cur.GraceUntil != 0 || cur.RevokedAt != 0 || cur.Revision != 1 {
		t.Fatalf("unexpected lifecycle fields: %+v", cur)
	}

	// Serialized metadata never contains token plaintext or refresh hashes.
	data, err := json.Marshal(sessions)
	if err != nil {
		t.Fatalf("marshal sessions: %v", err)
	}
	text := string(data)
	for _, forbidden := range []string{s1.AccessToken, s1.RefreshToken, sha256Hex(s1.RefreshToken), s2.RefreshToken} {
		if strings.Contains(text, forbidden) {
			t.Fatal("session metadata leaked token material")
		}
	}

	// Revoked families remain listed with metadata and current flag intact.
	clock.Advance(time.Second)
	revoked, err := m.RevokeSession(ctx(), ac1, ac2.FamilyID)
	if err != nil {
		t.Fatalf("revoke s2 family: %v", err)
	}
	if revoked.RevokedAt != clock.Now().UnixMilli() || revoked.Current {
		t.Fatalf("unexpected revoke result: %+v", revoked)
	}
	sessions, err = m.ListSessions(ctx(), ac1)
	if err != nil {
		t.Fatalf("list sessions after revoke: %v", err)
	}
	if len(sessions) != 3 {
		t.Fatalf("revoked family dropped from list: %d", len(sessions))
	}
	byID = map[string]SessionInfo{}
	for _, s := range sessions {
		byID[s.ID] = s
	}
	if byID[ac2.FamilyID].RevokedAt != revoked.RevokedAt {
		t.Fatalf("revoked metadata not listed: %+v", byID[ac2.FamilyID])
	}
	if !byID[ac1.FamilyID].Current || byID[ac3.FamilyID].Current {
		t.Fatal("current flag drifted after revoke")
	}
}

func TestRevokeSessionOwnershipIdempotencyAndCAS(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	adminAc := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	carolSess, carolID := inviteAndAccept(t, m, adminAc, "carol", "carolpass1", false, ci)
	carolAc := authenticate(t, m, carolSess, ci)

	// Ownership isolation: another account's family is not found and untouched.
	if _, err := m.RevokeSession(ctx(), adminAc, carolAc.FamilyID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("cross-account revoke should be not_found: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at = 0`, carolAc.FamilyID); n != 1 {
		t.Fatal("cross-account revoke modified the family")
	}
	if _, err := m.RevokeSession(ctx(), adminAc, "missing-family"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown family should be not_found: %v", err)
	}
	if _, err := m.RevokeSession(ctx(), AuthContext{}, carolAc.FamilyID); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("missing auth context should be unauthorized: %v", err)
	}
	if n := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE account_id = ? AND revoked_at = 0`, carolID); n != 1 {
		t.Fatal("carol's session should still be active")
	}

	clock.Advance(time.Second)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s2: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)
	revokedAt := clock.Now().UnixMilli()
	revoked, err := m.RevokeSession(ctx(), adminAc, ac2.FamilyID)
	if err != nil {
		t.Fatalf("revoke s2: %v", err)
	}
	if revoked.ID != ac2.FamilyID || revoked.Current || revoked.RevokedAt != revokedAt ||
		revoked.UpdatedAt != revokedAt || revoked.Revision != 2 || revoked.Generation != 1 ||
		revoked.DeviceID != s2.DeviceID {
		t.Fatalf("unexpected revoked metadata: %+v", revoked)
	}
	if got := dbInt(t, m, `SELECT revision FROM session_family WHERE id = ?`, ac2.FamilyID); got != 2 {
		t.Fatalf("revision after revoke = %d, want 2", got)
	}
	if _, err := m.Authenticate(ctx(), s2.AccessToken, s2.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("revoked family still authenticates: %v", err)
	}

	// Idempotent: already-revoked family returns the current row unchanged and
	// records no second audit event.
	clock.Advance(time.Second)
	again, err := m.RevokeSession(ctx(), adminAc, ac2.FamilyID)
	if err != nil {
		t.Fatalf("idempotent revoke: %v", err)
	}
	if again.RevokedAt != revokedAt || again.UpdatedAt != revokedAt || again.Revision != 2 {
		t.Fatalf("idempotent revoke mutated row: %+v", again)
	}

	// Concurrent revokes of one family bump the revision once (CAS/idempotency).
	clock.Advance(time.Second)
	s3, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s3: %v", err)
	}
	ac3 := authenticate(t, m, s3, ci)
	start := make(chan struct{})
	errs := make([]error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			_, errs[i] = m.RevokeSession(ctx(), adminAc, ac3.FamilyID)
		}(i)
	}
	close(start)
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("concurrent revoke %d: %v", i, err)
		}
	}
	if got := dbInt(t, m, `SELECT revision FROM session_family WHERE id = ?`, ac3.FamilyID); got != 2 {
		t.Fatalf("concurrent revoke revision = %d, want 2", got)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac3.FamilyID); got != 1 {
		t.Fatal("concurrent revoke did not revoke family")
	}

	// Audit: one session_revoked per really revoked family, no duplicates.
	events := listAudit(t, m, adminAc.Account.ID, 200)
	revokedEvents := map[string]int{}
	for _, ev := range events {
		if ev.Event != AuditEventSessionRevoked {
			continue
		}
		fam, _ := ev.Detail["family_id"].(string)
		revokedEvents[fam]++
	}
	if revokedEvents[ac2.FamilyID] != 1 || revokedEvents[ac3.FamilyID] != 1 {
		t.Fatalf("session_revoked audit counts = %+v", revokedEvents)
	}
}

func TestRevokeOtherSessionsKeepsCurrent(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac1 := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s2: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)
	clock.Advance(time.Second)
	s3, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s3: %v", err)
	}
	ac3 := authenticate(t, m, s3, ci)
	carolSess, _ := inviteAndAccept(t, m, ac1, "carol", "carolpass1", false, ci)
	carolAc := authenticate(t, m, carolSess, ci)

	// Already-revoked families are not counted.
	if _, err := m.RevokeSession(ctx(), ac1, ac3.FamilyID); err != nil {
		t.Fatalf("pre-revoke s3: %v", err)
	}
	clock.Advance(time.Second)
	n, err := m.RevokeOtherSessions(ctx(), ac1)
	if err != nil {
		t.Fatalf("revoke others: %v", err)
	}
	if n != 1 {
		t.Fatalf("revoke others count = %d, want 1", n)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at = 0`, ac1.FamilyID); got != 1 {
		t.Fatal("current family was revoked")
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at <> 0`, ac2.FamilyID); got != 1 {
		t.Fatal("other family was not revoked")
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE id = ? AND revoked_at = 0`, carolAc.FamilyID); got != 1 {
		t.Fatal("another account's family was revoked")
	}
	if _, err := m.Authenticate(ctx(), s1.AccessToken, s1.DeviceID, ci); err != nil {
		t.Fatalf("current family no longer authenticates: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s2.AccessToken, s2.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("other family still authenticates: %v", err)
	}
	if _, err := m.Authenticate(ctx(), carolSess.AccessToken, carolSess.DeviceID, ci); err != nil {
		t.Fatalf("carol no longer authenticates: %v", err)
	}

	// Second call is a no-op returning 0.
	clock.Advance(time.Second)
	n, err = m.RevokeOtherSessions(ctx(), ac1)
	if err != nil || n != 0 {
		t.Fatalf("second revoke others = (%d, %v), want (0, nil)", n, err)
	}
	if _, err := m.RevokeOtherSessions(ctx(), AuthContext{}); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("missing auth context should be unauthorized: %v", err)
	}

	events := listAudit(t, m, ac1.Account.ID, 200)
	counts := []float64{}
	revEvents := 0
	for _, ev := range events {
		if ev.Event != AuditEventSessionsRevoked {
			continue
		}
		revEvents++
		if c, ok := ev.Detail["count"].(float64); ok {
			counts = append(counts, c)
		}
		if ev.Detail["reason"] != "revoke_others" {
			t.Fatalf("unexpected revoke_others detail: %+v", ev.Detail)
		}
	}
	if revEvents != 2 || len(counts) != 2 {
		t.Fatalf("sessions_revoked audit events = %d details = %+v", revEvents, counts)
	}
	// Newest first: second call count 0, first call count 1.
	if counts[0] != 0 || counts[1] != 1 {
		t.Fatalf("sessions_revoked counts newest first = %+v, want [0 1]", counts)
	}
}

func TestRevokeAllSessions(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac1 := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s2: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)
	clock.Advance(time.Second)
	carolSess, _ := inviteAndAccept(t, m, ac1, "carol", "carolpass1", false, ci)

	// One already-revoked family is not counted.
	if _, err := m.RevokeSession(ctx(), ac1, ac2.FamilyID); err != nil {
		t.Fatalf("pre-revoke s2: %v", err)
	}
	clock.Advance(time.Second)
	n, err := m.RevokeAllSessions(ctx())
	if err != nil {
		t.Fatalf("revoke all: %v", err)
	}
	if n != 2 {
		t.Fatalf("revoke all count = %d, want 2", n)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE revoked_at = 0`); got != 0 {
		t.Fatalf("active families remain after kick-all: %d", got)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM session_family WHERE revoked_at <> 0`); got != 3 {
		t.Fatalf("revoked families = %d, want 3", got)
	}
	if _, err := m.Authenticate(ctx(), s1.AccessToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("admin family survived kick-all: %v", err)
	}
	if _, err := m.Authenticate(ctx(), carolSess.AccessToken, carolSess.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("carol family survived kick-all: %v", err)
	}

	clock.Advance(time.Second)
	n, err = m.RevokeAllSessions(ctx())
	if err != nil || n != 0 {
		t.Fatalf("second revoke all = (%d, %v), want (0, nil)", n, err)
	}

	events := listAudit(t, m, "", 200)
	kickEvents := 0
	foundCount2 := false
	foundCount0 := false
	for _, ev := range events {
		if ev.Event != AuditEventSessionsKicked {
			continue
		}
		kickEvents++
		if ev.AccountID != "" {
			t.Fatalf("sessions_kicked should have empty account id, got %q", ev.AccountID)
		}
		if c, ok := ev.Detail["count"].(float64); ok {
			if c == 2 {
				foundCount2 = true
			}
			if c == 0 {
				foundCount0 = true
			}
		}
	}
	if kickEvents != 2 || !foundCount2 || !foundCount0 {
		t.Fatalf("sessions_kicked audit = %d events (count2=%v count0=%v)", kickEvents, foundCount2, foundCount0)
	}
}

func TestRotateSigningKey(t *testing.T) {
	m, db, clock := openTestManager(t, testPolicy())
	ci := testCI()
	oldKeyID := m.activeSigningKeyID()
	oldSecret := dbString(t, m, `SELECT secret FROM signing_key WHERE id = ?`, oldKeyID)
	s1 := setupAdmin(t, m, ci)
	s1Ctx := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	rot1At := clock.Now().UnixMilli()
	rot1, err := m.RotateSigningKey(ctx())
	if err != nil {
		t.Fatalf("rotate 1: %v", err)
	}
	if rot1.ID == "" || rot1.ID == oldKeyID || rot1.CreatedAt != rot1At || rot1.RetiredAt != 0 {
		t.Fatalf("unexpected rotated key info: %+v", rot1)
	}
	if m.activeSigningKeyID() != rot1.ID {
		t.Fatalf("active key id = %q, want %q", m.activeSigningKeyID(), rot1.ID)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM signing_key WHERE retired_at = 0`); got != 1 {
		t.Fatalf("active keys = %d, want 1", got)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM signing_key`); got != 2 {
		t.Fatalf("total keys = %d, want 2", got)
	}
	if got := dbInt(t, m, `SELECT retired_at FROM signing_key WHERE id = ?`, oldKeyID); got != rot1At {
		t.Fatalf("old key retired_at = %d, want %d", got, rot1At)
	}
	newSecret := dbString(t, m, `SELECT secret FROM signing_key WHERE id = ?`, rot1.ID)
	if newSecret == oldSecret {
		t.Fatal("rotation reused old secret")
	}

	// The existing family was re-keyed to the new kid; tokens signed with the
	// retired kid are rejected.
	if _, err := m.Authenticate(ctx(), s1.AccessToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("old access token accepted after rotation: %v", err)
	}
	if got := dbString(t, m, `SELECT signing_key_id FROM session_family WHERE id = ?`, s1Ctx.FamilyID); got != rot1.ID {
		t.Fatalf("rekeyed family signing_key_id = %q, want %q", got, rot1.ID)
	}
	if _, err := m.Refresh(ctx(), s1.RefreshToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("old refresh token accepted after rotation: %v", err)
	}

	// New tokens use the new kid.
	clock.Advance(time.Second)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login after rotation: %v", err)
	}
	ac2 := authenticate(t, m, s2, ci)
	p2, err := m.parseToken(s2.RefreshToken, tokenTypeRefresh, false)
	if err != nil || p2.Kid != rot1.ID {
		t.Fatalf("new token kid = %q err=%v, want %q", p2.Kid, err, rot1.ID)
	}
	if got := dbString(t, m, `SELECT signing_key_id FROM session_family WHERE id = ?`, ac2.FamilyID); got != rot1.ID {
		t.Fatalf("new family signing_key_id = %q, want %q", got, rot1.ID)
	}

	// Reopen loads keys and preserves the active id; the retired-kid token is
	// still rejected under the reopened manager.
	m2, err := Open(db, testPolicy(), clock.Now)
	if err != nil {
		t.Fatalf("reopen after rotation: %v", err)
	}
	if m2.activeSigningKeyID() != rot1.ID {
		t.Fatalf("reopened active key = %q, want %q", m2.activeSigningKeyID(), rot1.ID)
	}
	if len(m2.keys) != 2 {
		t.Fatalf("reopened loaded keys = %d, want 2", len(m2.keys))
	}
	if _, err := m2.Authenticate(ctx(), s1.AccessToken, s1.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("retired-kid token accepted under reopened manager: %v", err)
	}

	// Second rotation retires the first rotated key; its retired peers stay put.
	clock.Advance(time.Second)
	rot2At := clock.Now().UnixMilli()
	rot2, err := m2.RotateSigningKey(ctx())
	if err != nil {
		t.Fatalf("rotate 2: %v", err)
	}
	if rot2.ID == rot1.ID || rot2.ID == oldKeyID || rot2.CreatedAt != rot2At || rot2.RetiredAt != 0 {
		t.Fatalf("unexpected second rotation info: %+v", rot2)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM signing_key WHERE retired_at = 0`); got != 1 {
		t.Fatalf("active keys after second rotation = %d, want 1", got)
	}
	if got := dbCount(t, m, `SELECT COUNT(*) FROM signing_key`); got != 3 {
		t.Fatalf("total keys after second rotation = %d, want 3", got)
	}
	if got := dbInt(t, m, `SELECT retired_at FROM signing_key WHERE id = ?`, rot1.ID); got != rot2At {
		t.Fatalf("first rotated key retired_at = %d, want %d", got, rot2At)
	}
	if got := dbInt(t, m, `SELECT retired_at FROM signing_key WHERE id = ?`, oldKeyID); got != rot1At {
		t.Fatalf("original key retired_at changed to %d, want %d", got, rot1At)
	}
	// The second rotation re-keys s2's family; the old kid is rejected.
	if _, err := m2.Authenticate(ctx(), s2.AccessToken, s2.DeviceID, ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("retired-kid token accepted after second rotation: %v", err)
	}
	if got := dbString(t, m2, `SELECT signing_key_id FROM session_family WHERE id = ?`, ac2.FamilyID); got != rot2.ID {
		t.Fatalf("family after second rotation signing_key_id = %q, want %q", got, rot2.ID)
	}
	clock.Advance(time.Second)
	s3, err := m2.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login after second rotation: %v", err)
	}
	p3, err := m2.parseToken(s3.RefreshToken, tokenTypeRefresh, false)
	if err != nil || p3.Kid != rot2.ID {
		t.Fatalf("third token kid = %q err=%v, want %q", p3.Kid, err, rot2.ID)
	}

	// key_rotated audit has key ids and no secret material.
	events := listAudit(t, m, "", 200)
	keyEvents := []AuditEvent{}
	for _, ev := range events {
		if ev.Event == AuditEventKeyRotated {
			keyEvents = append(keyEvents, ev)
		}
	}
	if len(keyEvents) != 2 {
		t.Fatalf("key_rotated audit events = %d, want 2", len(keyEvents))
	}
	if keyEvents[0].Detail["key_id"] != rot2.ID || keyEvents[0].Detail["retired_key_id"] != rot1.ID {
		t.Fatalf("newest key_rotated detail = %+v", keyEvents[0].Detail)
	}
	if keyEvents[1].Detail["key_id"] != rot1.ID || keyEvents[1].Detail["retired_key_id"] != oldKeyID {
		t.Fatalf("oldest key_rotated detail = %+v", keyEvents[1].Detail)
	}
	for _, ev := range keyEvents {
		data, _ := json.Marshal(ev.Detail)
		if strings.Contains(string(data), oldSecret) || strings.Contains(string(data), newSecret) {
			t.Fatal("key_rotated audit leaked secret material")
		}
	}
	if _, err := m.RotateSigningKey(ctx()); err != nil {
		t.Fatalf("rotate through original manager after reopen: %v", err)
	}
}

func TestListAuditFilteringLimitOrderAndSecrets(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login s2: %v", err)
	}
	clock.Advance(time.Second)
	if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("wrong login: %v", err)
	}
	clock.Advance(time.Second)
	if err := m.Logout(ctx(), s2.RefreshToken, false); err != nil {
		t.Fatalf("logout: %v", err)
	}
	clock.Advance(time.Second)
	carol, err := m.CreateAccount(ctx(), ac, CreateAccountParams{Username: "carol", Invite: true})
	if err != nil {
		t.Fatalf("create carol: %v", err)
	}
	clock.Advance(time.Second)
	inv, err := m.CreateInvitation(ctx(), ac, carol.ID)
	if err != nil {
		t.Fatalf("invite carol: %v", err)
	}
	clock.Advance(time.Second)
	if _, err := m.AcceptInvitation(ctx(), inv.Token, "carolpass1", ci); err != nil {
		t.Fatalf("accept carol: %v", err)
	}

	all := listAudit(t, m, "", 0)
	wantEvents := []string{
		AuditEventInvitationAccepted,
		AuditEventInvitationCreated,
		AuditEventAccountCreated,
		AuditEventLogout,
		AuditEventLoginFailed,
		AuditEventLogin,
		AuditEventSetup,
	}
	if len(all) != len(wantEvents) {
		t.Fatalf("audit event count = %d, want %d: %+v", len(all), len(wantEvents), all)
	}
	for i, want := range wantEvents {
		if all[i].Event != want {
			t.Fatalf("event %d = %q, want %q", i, all[i].Event, want)
		}
		if all[i].ID == "" || all[i].Detail == nil {
			t.Fatalf("event %d missing id/detail: %+v", i, all[i])
		}
		if i > 0 && all[i].CreatedAt > all[i-1].CreatedAt {
			t.Fatalf("events not newest-first at %d: %d > %d", i, all[i].CreatedAt, all[i-1].CreatedAt)
		}
	}
	// login_failed is not attached to an account and has an IP prefix only.
	for _, ev := range all {
		if ev.Event == AuditEventLoginFailed {
			if ev.AccountID != "" {
				t.Fatalf("login_failed account_id = %q, want empty", ev.AccountID)
			}
			if ev.Detail["ip_prefix"] != ipPrefix(ci.IP) {
				t.Fatalf("login_failed detail = %+v", ev.Detail)
			}
		}
		if ev.Event == AuditEventLogout && ev.AccountID != ac.Account.ID {
			t.Fatalf("logout account_id = %q, want %q", ev.AccountID, ac.Account.ID)
		}
		if ev.Event == AuditEventInvitationAccepted && ev.Detail["family_id"] == "" {
			t.Fatalf("invitation_accepted detail = %+v", ev.Detail)
		}
	}

	// Account filter excludes other accounts and account-less failures.
	adminEvents := listAudit(t, m, ac.Account.ID, 50)
	if len(adminEvents) != 3 {
		t.Fatalf("admin audit events = %d, want 3: %+v", len(adminEvents), adminEvents)
	}
	for i, want := range []string{AuditEventLogout, AuditEventLogin, AuditEventSetup} {
		if adminEvents[i].Event != want {
			t.Fatalf("admin event %d = %q, want %q", i, adminEvents[i].Event, want)
		}
	}
	carolEvents := listAudit(t, m, carol.ID, 50)
	if len(carolEvents) != 3 {
		t.Fatalf("carol audit events = %d, want 3: %+v", len(carolEvents), carolEvents)
	}
	for i, want := range []string{AuditEventInvitationAccepted, AuditEventInvitationCreated, AuditEventAccountCreated} {
		if carolEvents[i].Event != want {
			t.Fatalf("carol event %d = %q, want %q", i, carolEvents[i].Event, want)
		}
	}
	if filtered := listAudit(t, m, "nobody", 50); len(filtered) != 0 {
		t.Fatalf("unknown account audit events = %d, want 0", len(filtered))
	}
	if limited := listAudit(t, m, "", 2); len(limited) != 2 || limited[0].Event != AuditEventInvitationAccepted || limited[1].Event != AuditEventInvitationCreated {
		t.Fatalf("limited audit = %+v", limited)
	}

	// No secrets, token material, hashes, passwords, or full IPs in detail_json.
	forbidden := []string{
		"password123", "carolpass1", "wrong-password",
		s1.AccessToken, s1.RefreshToken, s2.AccessToken, s2.RefreshToken,
		sha256Hex(s2.RefreshToken), ci.IP, ci.UserAgent,
	}
	var rawDetail []string
	if err := m.db.Read(ctx(), func(tx storage.Tx) error {
		rows, err := tx.Query(ctx(), `SELECT detail_json FROM auth_audit`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d string
			if err := rows.Scan(&d); err != nil {
				return err
			}
			rawDetail = append(rawDetail, d)
		}
		return rows.Err()
	}); err != nil {
		t.Fatalf("read raw audit detail: %v", err)
	}
	if len(rawDetail) != len(wantEvents) {
		t.Fatalf("raw audit rows = %d, want %d", len(rawDetail), len(wantEvents))
	}
	for _, d := range rawDetail {
		for _, secret := range forbidden {
			if secret != "" && strings.Contains(d, secret) {
				t.Fatalf("audit detail leaked %q: %s", secret, d)
			}
		}
	}

	// Bulk rows exercise limit clamping (default 50, max 200) and tie ordering.
	base := clock.Now().UnixMilli() + 100000
	err = m.db.Write(ctx(), func(tx storage.Tx) error {
		for i := 0; i < 205; i++ {
			if _, err := tx.Exec(ctx(),
				`INSERT INTO auth_audit (id, account_id, event, detail_json, created_at) VALUES (?,?,?,?,?)`,
				fmt.Sprintf("bulk-%03d", i), "limit-acct", "bulk", `{}`, base+int64(i)); err != nil {
				return err
			}
		}
		for _, id := range []string{"tie-a", "tie-b"} {
			if _, err := tx.Exec(ctx(),
				`INSERT INTO auth_audit (id, account_id, event, detail_json, created_at) VALUES (?,?,?,?,?)`,
				id, "tie-acct", "bulk", `{}`, base); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("insert bulk audit rows: %v", err)
	}
	if got := listAudit(t, m, "limit-acct", 0); len(got) != 50 || got[0].CreatedAt != base+204 || got[49].CreatedAt != base+155 {
		t.Fatalf("default limit list len=%d first=%d last=%d", len(got), got[0].CreatedAt, got[len(got)-1].CreatedAt)
	}
	if got := listAudit(t, m, "limit-acct", -5); len(got) != 50 {
		t.Fatalf("negative limit len = %d, want 50", len(got))
	}
	if got := listAudit(t, m, "limit-acct", 1); len(got) != 1 || got[0].CreatedAt != base+204 {
		t.Fatalf("limit 1 list = %+v", got)
	}
	clamped := listAudit(t, m, "limit-acct", 500)
	if len(clamped) != 200 || clamped[0].CreatedAt != base+204 || clamped[199].CreatedAt != base+5 {
		t.Fatalf("clamped limit len=%d first=%d last=%d", len(clamped), clamped[0].CreatedAt, clamped[len(clamped)-1].CreatedAt)
	}
	ties := listAudit(t, m, "tie-acct", 10)
	if len(ties) != 2 || ties[0].ID != "tie-b" || ties[1].ID != "tie-a" {
		t.Fatalf("tie ordering = %+v", ties)
	}
}

func TestAuditCoversExistingSecurityOperations(t *testing.T) {
	m, _, clock := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac := authenticate(t, m, s1, ci)

	clock.Advance(time.Second)
	if err := m.StepUp(ctx(), ac, "password123", ci); err != nil {
		t.Fatalf("step-up: %v", err)
	}
	clock.Advance(time.Second)
	bob, err := m.CreateAccount(ctx(), ac, CreateAccountParams{Username: "bob", Invite: true})
	if err != nil {
		t.Fatalf("create bob: %v", err)
	}
	clock.Advance(time.Second)
	bobUpdated, err := m.UpdateAccount(ctx(), ac, bob.ID, bob.Revision, AccountPatch{Username: ptrString("Robert")})
	if err != nil {
		t.Fatalf("update bob: %v", err)
	}
	clock.Advance(time.Second)
	if err := m.DeleteAccount(ctx(), ac, bob.ID, bobUpdated.Revision); err != nil {
		t.Fatalf("delete bob: %v", err)
	}
	clock.Advance(time.Second)
	if err := m.ChangePassword(ctx(), ac, "password123", "newpassword1", ci); err != nil {
		t.Fatalf("change password: %v", err)
	}

	events := listAudit(t, m, "", 200)
	seen := map[string]bool{}
	for _, ev := range events {
		seen[ev.Event] = true
		data, _ := json.Marshal(ev.Detail)
		for _, forbidden := range []string{"password123", "newpassword1", s1.AccessToken, s1.RefreshToken, ci.IP} {
			if strings.Contains(string(data), forbidden) {
				t.Fatalf("event %s detail leaked %q: %s", ev.Event, forbidden, data)
			}
		}
	}
	for _, want := range []string{
		AuditEventSetup, AuditEventStepUp, AuditEventAccountCreated,
		AuditEventAccountUpdated, AuditEventAccountDeleted, AuditEventPasswordChanged,
	} {
		if !seen[want] {
			t.Fatalf("missing audit event %q in %+v", want, seen)
		}
	}
	// Update and delete carry the acting admin id, never a password.
	for _, ev := range events {
		if ev.Event == AuditEventAccountUpdated && ev.Detail["actor_id"] != ac.Account.ID {
			t.Fatalf("account_updated detail = %+v", ev.Detail)
		}
		if ev.Event == AuditEventAccountDeleted && ev.Detail["actor_id"] != ac.Account.ID {
			t.Fatalf("account_deleted detail = %+v", ev.Detail)
		}
	}
}

func TestAuditFailureDoesNotFailPrimaryOperations(t *testing.T) {
	m, _, _ := openTestManager(t, testPolicy())
	ci := testCI()
	s1 := setupAdmin(t, m, ci)
	ac := authenticate(t, m, s1, ci)

	if err := m.db.Write(ctx(), func(tx storage.Tx) error {
		_, err := tx.Exec(ctx(), `DROP TABLE auth_audit`)
		return err
	}); err != nil {
		t.Fatalf("drop auth_audit: %v", err)
	}

	// Login success works even though the audit insert fails.
	s2, err := m.Login(ctx(), "admin", "password123", ci)
	if err != nil {
		t.Fatalf("login with broken audit storage: %v", err)
	}
	// Login failure still returns unauthorized, not internal.
	if _, err := m.Login(ctx(), "admin", "wrong-password", ci); !apperr.Is(err, apperr.CodeUnauthorized) {
		t.Fatalf("failed login with broken audit storage: %v", err)
	}
	if _, err := m.Authenticate(ctx(), s2.AccessToken, s2.DeviceID, ci); err != nil {
		t.Fatalf("session from login with broken audit storage invalid: %v", err)
	}
	if err := m.Logout(ctx(), s2.RefreshToken, false); err != nil {
		t.Fatalf("logout with broken audit storage: %v", err)
	}
	if n, err := m.RevokeOtherSessions(ctx(), ac); err != nil || n != 0 {
		t.Fatalf("revoke others with broken audit storage = (%d, %v)", n, err)
	}
	if _, err := m.RevokeAllSessions(ctx()); err != nil {
		t.Fatalf("revoke all with broken audit storage: %v", err)
	}
	if _, err := m.RotateSigningKey(ctx()); err != nil {
		t.Fatalf("rotate key with broken audit storage: %v", err)
	}
	if _, err := m.ListAudit(ctx(), "", 10); !apperr.Is(err, apperr.CodeInternal) {
		t.Fatalf("list audit with missing table should be internal: %v", err)
	}
}
