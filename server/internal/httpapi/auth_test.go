package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAuthStatusSetupLoopbackOnly(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	// Fresh install status.
	resp := h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	status := resp.mapBody(t)
	if status["mode"] != "single" || status["has_accounts"] != false ||
		status["setup_allowed"] != true || status["authenticated"] != false {
		t.Fatalf("fresh status = %v", status)
	}
	if _, ok := status["account"]; ok {
		t.Fatalf("fresh status should omit account: %v", status)
	}

	// Untrusted forwarded headers make setup not loopback.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	}, map[string]string{"X-Forwarded-For": "203.0.113.9"})
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("setup via forwarded header code = %q", e.Code)
	}

	// Non-loopback remote address is rejected (direct handler call with the
	// httptest default non-loopback RemoteAddr).
	body, _ := json.Marshal(map[string]any{"username": "admin", "password": "password123"})
	req := httptest.NewRequest(http.MethodPost, "/auth/setup", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.edge.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("non-loopback setup status = %d body=%s", rec.Code, rec.Body.String())
	}

	// Still no accounts exist.
	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if resp.mapBody(t)["has_accounts"] != false {
		t.Fatal("rejected setup created an account")
	}

	// Loopback setup succeeds.
	jarClient := newJarClient(t)
	resp = h.jsonReq(t, jarClient, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)
	if sess.Account.Username != "admin" || !sess.Account.IsAdmin || !sess.Account.Active || !sess.Account.HasPassword {
		t.Fatalf("setup account = %+v", sess.Account)
	}
	if sess.Account.Revision != 1 {
		t.Fatalf("setup revision = %d", sess.Account.Revision)
	}
	if sess.AccessExpiresAt <= time.Now().UnixMilli() || sess.RefreshExpiresAt <= sess.AccessExpiresAt {
		t.Fatalf("session expiries = %d / %d", sess.AccessExpiresAt, sess.RefreshExpiresAt)
	}
	// Cookie attributes: HttpOnly, SameSite=Lax, Path=/.
	setCookies := rawSetCookies(resp)
	for _, name := range []string{"cd_access", "cd_refresh", "cd_device"} {
		found := false
		for _, line := range strings.Split(setCookies, "\n") {
			if !strings.HasPrefix(line, name+"=") {
				continue
			}
			found = true
			if !strings.Contains(line, "HttpOnly") || !strings.Contains(line, "SameSite=Lax") || !strings.Contains(line, "Path=/") {
				t.Fatalf("%s cookie attributes missing: %s", name, line)
			}
		}
		if !found {
			t.Fatalf("missing %s Set-Cookie in %s", name, setCookies)
		}
	}

	// Status with session cookies reports authenticated + account.
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	status = resp.mapBody(t)
	if status["has_accounts"] != true || status["setup_allowed"] != false || status["authenticated"] != true {
		t.Fatalf("authenticated status = %v", status)
	}
	acct, ok := status["account"].(map[string]any)
	if !ok || acct["id"] != sess.Account.ID {
		t.Fatalf("status account = %v", status["account"])
	}

	// Second setup conflicts even from loopback.
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/auth/setup", map[string]any{
		"username": "other", "password": "password123",
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("second setup code = %q", e.Code)
	}
}

func TestSessionCookieFlowRefreshRotationLogout(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusOK)
	cookies := cookieValues(resp)
	for _, name := range []string{"cd_access", "cd_refresh", "cd_device"} {
		if cookies[name] == "" {
			t.Fatalf("setup missing cookie %s", name)
		}
	}

	// Access cookie alone (missing device cookie) is a device mismatch 403.
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": cookieHeader(cookies, "cd_access"),
	})
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("missing device code = %q", e.Code)
	}

	// Full cookies authenticate; wrong device cookie is forbidden too.
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(cookies),
	})
	resp.expect(t, http.StatusOK)
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": cookieHeader(cookies, "cd_access") + "; cd_device=wrong",
	})
	resp.expect(t, http.StatusForbidden)

	// Refresh with empty body rotates the family.
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(cookies, "cd_refresh", "cd_device"),
	})
	resp.expect(t, http.StatusOK)
	rotated := cookieValues(resp)
	if rotated["cd_refresh"] == "" || rotated["cd_refresh"] == cookies["cd_refresh"] {
		t.Fatal("refresh did not rotate the refresh token")
	}
	if rotated["cd_access"] == "" || rotated["cd_access"] == cookies["cd_access"] {
		t.Fatal("refresh did not issue a new access token")
	}
	if rotated["cd_device"] != cookies["cd_device"] {
		t.Fatalf("device id changed on refresh: %q -> %q", cookies["cd_device"], rotated["cd_device"])
	}

	// Previous refresh token replays within grace and returns the same winning
	// refresh credential.
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(cookies, "cd_refresh", "cd_device"),
	})
	resp.expect(t, http.StatusOK)
	replayed := cookieValues(resp)
	if replayed["cd_refresh"] != rotated["cd_refresh"] {
		t.Fatal("grace replay did not return the winning refresh credential")
	}

	// New access token authenticates.
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(rotated),
	})
	resp.expect(t, http.StatusOK)

	// Logout revokes the family and clears all cookies.
	resp = h.request(t, client, http.MethodPost, "/auth/logout", []byte(`{}`), "application/json", map[string]string{
		"Cookie": fmtCookieHeader(rotated),
	})
	resp.expect(t, http.StatusOK)
	cleared := rawSetCookies(resp)
	for _, name := range []string{"cd_access", "cd_refresh", "cd_device"} {
		if !strings.Contains(cleared, name+"=;") || !strings.Contains(cleared, "Max-Age=0") {
			t.Fatalf("logout did not clear %s: %s", name, cleared)
		}
	}
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(rotated),
	})
	resp.expect(t, http.StatusUnauthorized)
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(rotated),
	})
	resp.expect(t, http.StatusUnauthorized)

	// Device mismatch on refresh revokes the family.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/login", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusOK)
	loginCookies := cookieValues(resp)
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(loginCookies, "cd_refresh") + "; cd_device=wrong-device",
	})
	resp.expect(t, http.StatusForbidden)
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(loginCookies, "cd_refresh", "cd_device"),
	})
	resp.expect(t, http.StatusUnauthorized)
}

func TestStepUpGateSignalDrift(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	jarClient := newJarClient(t)
	agentA := map[string]string{"User-Agent": "AgentA/1.0"}
	agentB := map[string]string{"User-Agent": "AgentB/2.0"}

	h.setupAdmin(t, jarClient, agentA)

	resp := h.jsonReq(t, jarClient, http.MethodGet, "/account", nil, agentA)
	resp.expect(t, http.StatusOK)

	// User-agent drift on a session route requires step-up.
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil, agentB)
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "step_up_required" {
		t.Fatalf("drift code = %q", e.Code)
	}

	// Original signals still authenticate (no family revocation on drift).
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil, agentA)
	resp.expect(t, http.StatusOK)

	// Step-up in the bound signal context succeeds.
	resp = h.jsonReq(t, jarClient, http.MethodPost, "/auth/step-up", map[string]any{
		"password": "password123",
	}, agentA)
	resp.expect(t, http.StatusOK)
	var step struct {
		StepUp bool `json:"step_up"`
	}
	resp.decode(t, &step)
	if !step.StepUp {
		t.Fatalf("step-up body = %s", string(resp.Body))
	}

	// A drifted session can still reach step-up and rebind to the new signals.
	resp = h.jsonReq(t, jarClient, http.MethodPost, "/auth/step-up", map[string]any{
		"password": "password123",
	}, agentB)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil, agentB)
	resp.expect(t, http.StatusOK)

	// The old signal now requires step-up.
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil, agentA)
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "step_up_required" {
		t.Fatalf("old signal drift code = %q", e.Code)
	}
}

func TestChangePasswordClearsCookiesAndRevokesSessions(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	jarClient := newJarClient(t)
	h.setupAdmin(t, jarClient)

	resp := h.jsonReq(t, jarClient, http.MethodPost, "/account/password", map[string]any{
		"current_password": "password123",
		"new_password":     "newpassword456",
	})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("change password body = %q", string(resp.Body))
	}
	if cleared := rawSetCookies(resp); !strings.Contains(cleared, "cd_access=;") {
		t.Fatalf("change password did not clear cookies: %s", cleared)
	}

	// Old session cookies no longer authenticate.
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)

	// Old password fails; new password logs in.
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/auth/login", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusUnauthorized)
	h.login(t, jarClient, "admin", "newpassword456")

	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Wrong current password is rejected without revoking the session.
	resp = h.jsonReq(t, jarClient, http.MethodPost, "/account/password", map[string]any{
		"current_password": "wrong-password",
		"new_password":     "anotherpass789",
	})
	resp.expect(t, http.StatusUnauthorized)
	resp = h.jsonReq(t, jarClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
}

func TestInvitationAcceptFlow(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	adminClient := newJarClient(t)
	h.setupAdmin(t, adminClient)

	resp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "Bob", "is_admin": false, "invite": true,
	})
	resp.expect(t, http.StatusOK)
	var created struct {
		Account testAccount `json:"account"`
	}
	resp.decode(t, &created)
	if created.Account.Username != "bob" || created.Account.HasPassword || created.Account.Active || created.Account.IsAdmin {
		t.Fatalf("created account = %+v", created.Account)
	}

	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+created.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token     string `json:"token"`
		ExpiresAt int64  `json:"expires_at"`
	}
	resp.decode(t, &inv)
	if inv.Token == "" || inv.ExpiresAt <= time.Now().UnixMilli() {
		t.Fatalf("invitation = %+v", inv)
	}

	// Bad token rejected.
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/invitations/accept", map[string]any{
		"token": "not-a-token", "password": "bobpassword",
	})
	resp.expect(t, http.StatusUnauthorized)

	// Accept sets password, consumes invite, and opens a session.
	bobClient := newJarClient(t)
	resp = h.jsonReq(t, bobClient, http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)
	if sess.Account.ID != created.Account.ID || !sess.Account.HasPassword {
		t.Fatalf("accept session = %+v", sess)
	}
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	if !sess.Account.Active {
		t.Fatalf("accept did not activate account: %+v", sess.Account)
	}

	// Invitation token cannot be reused.
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "bobpassword",
	})
	resp.expect(t, http.StatusUnauthorized)

	// Account can now log in normally.
	loginClient := newJarClient(t)
	h.login(t, loginClient, "bob", "bobpassword")
}
