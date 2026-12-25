package httpapi_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func edgeRequest(h *testHarness, method, path string, body any, remoteAddr string) *httptest.ResponseRecorder {
	payload := []byte(nil)
	if body != nil {
		payload, _ = json.Marshal(body)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(payload))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if remoteAddr != "" {
		req.RemoteAddr = remoteAddr
	}
	req.Host = "localhost"
	rec := httptest.NewRecorder()
	h.edge.Handler().ServeHTTP(rec, req)
	return rec
}

func decodeRec(t *testing.T, rec *httptest.ResponseRecorder, v any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), v); err != nil {
		t.Fatalf("decode body %q: %v", rec.Body.String(), err)
	}
}

func setupPasswordless(t *testing.T, h *testHarness, client *http.Client, username string) testSession {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": username})
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)
	return sess
}

func assertAuthStatus(t *testing.T, body map[string]any, mode string, userCount float64, hasAccounts, loginRequired, autoLogin bool) {
	t.Helper()
	if body["mode"] != mode || body["user_count"] != userCount || body["has_accounts"] != hasAccounts ||
		body["login_required"] != loginRequired || body["auto_login"] != autoLogin ||
		body["step_up_required"] != false {
		t.Fatalf("auth status = %v, want mode=%s user_count=%v has_accounts=%v login_required=%v auto_login=%v step_up_required=false",
			body, mode, userCount, hasAccounts, loginRequired, autoLogin)
	}
	if _, ok := body["single_account_id"]; ok {
		t.Fatalf("auth status exposes removed single_account_id: %v", body)
	}
}

func TestDerivedAuthStatusOptionalSetupAndLoopbackAutoEnter(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)

	resp := h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	status := resp.mapBody(t)
	assertAuthStatus(t, status, "single", 0, false, false, false)
	if status["setup_allowed"] != true || status["authenticated"] != false {
		t.Fatalf("fresh status = %v", status)
	}

	// Optional setup password: empty password creates a passwordless admin;
	// a non-empty password enforces minimum length.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": "short", "password": "short"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("short setup password code = %q", e.Code)
	}
	sess := setupPasswordless(t, h, client, "local")
	if sess.Account.HasPassword || !sess.Account.IsAdmin || !sess.Account.Active {
		t.Fatalf("passwordless setup account = %+v", sess.Account)
	}

	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	status = resp.mapBody(t)
	assertAuthStatus(t, status, "single", 1, true, false, true)
	if status["setup_allowed"] != false || status["authenticated"] != true {
		t.Fatalf("post-setup status = %v", status)
	}

	// Fresh loopback client auto-enters via /auth/status with a real session.
	fresh := newJarClient(t)
	resp = h.jsonReq(t, fresh, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	body := resp.mapBody(t)
	if body["authenticated"] != true || body["account"].(map[string]any)["id"] != sess.Account.ID {
		t.Fatalf("auto-enter status = %v", body)
	}
	if cookieValues(resp)["cd_access"] == "" || cookieValues(resp)["cd_refresh"] == "" || cookieValues(resp)["cd_device"] == "" {
		t.Fatalf("auto-enter status did not set session cookies: %s", rawSetCookies(resp))
	}
	resp = h.jsonReq(t, fresh, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Only the status route signs in; any other route refuses without a session.
	raw := newRawClient()
	resp = h.jsonReq(t, raw, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	resp = h.jsonReq(t, raw, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	firstSession := resp.mapBody(t)["session_id"]
	autoCookies := cookieValues(resp)
	resp = h.request(t, raw, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusOK)

	// Non-loopback clients never auto-enter: /account stays 401, status is
	// anonymous, and passwordless login is rejected.
	rec := edgeRequest(h, http.MethodGet, "/account", nil, "203.0.113.5:41234")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("non-loopback /account status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = edgeRequest(h, http.MethodGet, "/auth/status", nil, "203.0.113.5:41234")
	if rec.Code != http.StatusOK {
		t.Fatalf("non-loopback /auth/status status = %d", rec.Code)
	}
	var remoteStatus map[string]any
	decodeRec(t, rec, &remoteStatus)
	if remoteStatus["authenticated"] != false || remoteStatus["setup_allowed"] != false || remoteStatus["has_accounts"] != true {
		t.Fatalf("non-loopback status = %v", remoteStatus)
	}
	if len(rec.Result().Cookies()) != 0 {
		t.Fatalf("non-loopback status set cookies: %v", rec.Result().Cookies())
	}
	rec = edgeRequest(h, http.MethodPost, "/auth/login", map[string]any{"username": "local", "password": ""}, "203.0.113.5:41234")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("non-loopback passwordless login status = %d body=%s", rec.Code, rec.Body.String())
	}

	// Logout revokes the family; the next status request signs in afresh.
	resp = h.request(t, raw, http.MethodPost, "/auth/logout", []byte(`{}`), "application/json", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusOK)
	resp = h.request(t, raw, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusUnauthorized)
	resp = h.request(t, raw, http.MethodGet, "/auth/status", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusOK)
	if id := resp.mapBody(t)["session_id"]; id == "" || id == nil || id == firstSession {
		t.Fatalf("session_id after a new sign-in = %v, before %v", id, firstSession)
	}
	reentered := cookieValues(resp)
	if reentered["cd_refresh"] == "" || reentered["cd_refresh"] == autoCookies["cd_refresh"] {
		t.Fatalf("auto-enter after logout did not issue fresh credentials: %s", rawSetCookies(resp))
	}

	// Passworded single admin: login required, auto_login false, no auto-enter.
	h2 := newHarness(t, harnessOptions{})
	pwClient := newJarClient(t)
	h2.setupAdmin(t, pwClient)
	resp = h2.jsonReq(t, pwClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	assertAuthStatus(t, resp.mapBody(t), "single", 1, true, true, false)
	resp = h2.jsonReq(t, newRawClient(), http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
}

func TestSingleUserSetAndClearPasswordLoginSwitching(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	setupPasswordless(t, h, client, "local")

	// Single user sets a password: switches to login required, no auto-enter.
	resp := h.jsonReq(t, client, http.MethodPost, "/account/password", map[string]any{
		"current_password": "", "new_password": "localpass1",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	assertAuthStatus(t, resp.mapBody(t), "single", 1, true, true, false)
	resp = h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	// Change-password response cleared cookies; log in with the new password.
	client = newJarClient(t)
	h.login(t, client, "local", "localpass1")
	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	assertAuthStatus(t, resp.mapBody(t), "single", 1, true, true, false)

	// Clear rejected with mismatched current password and once another user
	// row exists; success only while sole account.
	resp = h.jsonReq(t, client, http.MethodPost, "/account/password/clear", map[string]any{"current_password": "wrong-password"})
	resp.expect(t, http.StatusUnauthorized)
	resp = h.jsonReq(t, client, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123",
	})
	resp.expect(t, http.StatusOK)
	var bob accountEnvelope
	resp.decode(t, &bob)
	resp = h.jsonReq(t, client, http.MethodPost, "/account/password/clear", map[string]any{"current_password": "localpass1"})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); !strings.Contains(e.Error, "remove all other users before clearing the password") {
		t.Fatalf("clear with other users error = %+v", e)
	}
	resp = h.jsonReq(t, client, http.MethodDelete, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodPost, "/account/password/clear", map[string]any{"current_password": "localpass1"})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("clear password body = %q", string(resp.Body))
	}
	// Current session stays signed in; status switches back to auto-login.
	resp = h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	assertAuthStatus(t, resp.mapBody(t), "single", 1, true, false, true)
	// Clearing an already-passwordless account is rejected; passwordless
	// login is rejected.
	resp = h.jsonReq(t, client, http.MethodPost, "/account/password/clear", map[string]any{})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/auth/login", map[string]any{"username": "local", "password": ""})
	resp.expect(t, http.StatusUnauthorized)
	// Audit records password_cleared.
	resp = h.jsonReq(t, client, http.MethodGet, "/admin/audit?limit=200", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"password_cleared"`) {
		t.Fatalf("audit missing password_cleared: %s", string(resp.Body))
	}
}

func TestCreateAccountPasswordActorPasswordAndInvitationLifecycle(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	setupPasswordless(t, h, admin, "local")

	// Active creation requires a password; passwordless actor requires
	// actor_password when adding any row.
	resp := h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{"username": "nopass"})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "password": "short"})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123",
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" || !strings.Contains(e.Detail+e.Error, "actor_password") {
		t.Fatalf("missing actor_password error = %+v", e)
	}
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123", "actor_password": "short",
	})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123", "actor_password": "localpass1",
	})
	resp.expect(t, http.StatusOK)
	var bob accountEnvelope
	resp.decode(t, &bob)
	if !bob.Account.Active || !bob.Account.HasPassword || bob.Account.IsAdmin {
		t.Fatalf("created bob = %+v", bob.Account)
	}
	// Actor stays signed in (current family preserved) and the actor password
	// was set atomically.
	resp = h.jsonReq(t, admin, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	h.login(t, newJarClient(t), "local", "localpass1")
	resp = h.jsonReq(t, admin, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	assertAuthStatus(t, resp.mapBody(t), "multi", 2, true, true, false)

	// Actor now has a password, so actor_password must be absent.
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "carol", "password": "carolpass123", "actor_password": "whatever1",
	})
	resp.expect(t, http.StatusBadRequest)

	// invite=true creates an inactive passwordless account; password is
	// rejected with invite; invitation acceptance activates atomically.
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "dave", "invite": true, "password": "davepass123",
	})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{"username": "dave", "invite": true})
	resp.expect(t, http.StatusOK)
	var dave accountEnvelope
	resp.decode(t, &dave)
	if dave.Account.Active || dave.Account.HasPassword {
		t.Fatalf("invited dave = %+v", dave.Account)
	}
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/auth/login", map[string]any{"username": "dave", "password": ""})
	resp.expect(t, http.StatusUnauthorized)
	// Invitation requires an inactive passwordless target.
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts/"+bob.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts/"+dave.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &inv)
	daveClient := newJarClient(t)
	resp = h.jsonReq(t, daveClient, http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "davepass123",
	})
	resp.expect(t, http.StatusOK)
	var accepted testSession
	resp.decode(t, &accepted)
	if !accepted.Account.Active || !accepted.Account.HasPassword {
		t.Fatalf("accepted dave = %+v", accepted.Account)
	}
	resp = h.jsonReq(t, daveClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Invited account stays inactive/blocked from activation until it has a
	// password, and adding an invited row to a passwordless actor requires
	// actor_password.
	h2 := newHarness(t, harnessOptions{})
	admin2 := newJarClient(t)
	setupPasswordless(t, h2, admin2, "local")
	resp = h2.jsonReq(t, admin2, http.MethodPost, "/admin/accounts", map[string]any{"username": "eve", "invite": true})
	resp.expect(t, http.StatusBadRequest)
	resp = h2.jsonReq(t, admin2, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "eve", "invite": true, "actor_password": "localpass1",
	})
	resp.expect(t, http.StatusOK)
	var eve accountEnvelope
	resp.decode(t, &eve)
	if eve.Account.Active || eve.Account.HasPassword {
		t.Fatalf("invited eve = %+v", eve.Account)
	}
	// Actor stays signed in after the atomic actor_password set.
	resp = h2.jsonReq(t, admin2, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	resp = h2.jsonReq(t, admin2, http.MethodPatch, "/admin/accounts/"+eve.Account.ID, map[string]any{
		"expected_revision": eve.Account.Revision, "active": true,
	})
	resp.expect(t, http.StatusConflict)
	// Multi-row state never auto-enters fresh loopback clients.
	resp = h2.jsonReq(t, newRawClient(), http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	// Create an active passworded account: single-account restriction is gone.
	resp = h2.jsonReq(t, admin2, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "frank", "password": "frankpass123",
	})
	resp.expect(t, http.StatusOK)
	frank := newJarClient(t)
	h2.login(t, frank, "frank", "frankpass123")
	resp = h2.jsonReq(t, frank, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
}

func TestLockoutGuardsAndAccountDeletionHTTP(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	adminSess := h.setupAdmin(t, admin)

	// Self demote, self deactivate, self delete are rejected.
	resp := h.jsonReq(t, admin, http.MethodPatch, "/admin/accounts/"+adminSess.Account.ID, map[string]any{
		"expected_revision": adminSess.Account.Revision, "is_admin": false,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); !strings.Contains(e.Error, "another admin") {
		t.Fatalf("self demote error = %+v", e)
	}
	resp = h.jsonReq(t, admin, http.MethodPatch, "/admin/accounts/"+adminSess.Account.ID, map[string]any{
		"expected_revision": adminSess.Account.Revision, "active": false,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, admin, http.MethodDelete, "/admin/accounts/"+adminSess.Account.ID, map[string]any{
		"expected_revision": adminSess.Account.Revision,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); !strings.Contains(e.Error, "another admin") {
		t.Fatalf("self delete error = %+v", e)
	}

	// Another active admin can demote and delete the original admin; self
	// guards still apply to the remaining admin.
	bobResp := h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "is_admin": true, "password": "bobpass123",
	})
	bobResp.expect(t, http.StatusOK)
	var bob accountEnvelope
	bobResp.decode(t, &bob)
	bobClient := newJarClient(t)
	h.login(t, bobClient, "bob", "bobpass123")

	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/accounts/"+adminSess.Account.ID, map[string]any{
		"expected_revision": adminSess.Account.Revision, "is_admin": false,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision, "is_admin": false,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, bobClient, http.MethodDelete, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision,
	})
	resp.expect(t, http.StatusConflict)
	// Delete the demoted account; bob becomes the sole account: single mode,
	// login still required.
	resp = h.jsonReq(t, bobClient, http.MethodDelete, "/admin/accounts/"+adminSess.Account.ID, map[string]any{
		"expected_revision": adminSess.Account.Revision + 1,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	assertAuthStatus(t, resp.mapBody(t), "single", 1, true, true, false)

	// clear_password PATCH guards: with another user row clear conflicts;
	// password+clear is mutually exclusive; sole-account clear succeeds and
	// keeps the session.
	carolResp := h.jsonReq(t, bobClient, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "carol", "password": "carolpass123",
	})
	carolResp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision, "clear_password": true,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); !strings.Contains(e.Error, "remove all other users before clearing the password") {
		t.Fatalf("clear with other users error = %+v", e)
	}
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision, "clear_password": true, "password": "newpass123",
	})
	resp.expect(t, http.StatusBadRequest)
	var carol accountEnvelope
	carolResp.decode(t, &carol)
	resp = h.jsonReq(t, bobClient, http.MethodDelete, "/admin/accounts/"+carol.Account.ID, map[string]any{
		"expected_revision": carol.Account.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision, "clear_password": true,
	})
	resp.expect(t, http.StatusOK)
	var cleared accountEnvelope
	resp.decode(t, &cleared)
	if cleared.Account.HasPassword {
		t.Fatalf("cleared account still has password: %+v", cleared.Account)
	}
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": cleared.Account.Revision, "clear_password": true,
	})
	resp.expect(t, http.StatusConflict)
}

func TestSystemConfigRejectsAuthModeSwitchAndAdminActor(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)

	resp := h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"auth": map[string]any{"mode": "multi"}},
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("auth.mode patch code = %q", e.Code)
	}
	// Removed single_account_id field is rejected by strict decode.
	resp = h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"http": map[string]any{"max_body_bytes": 1024}},
		"single_account_id": "someone",
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("single_account_id field code = %q", e.Code)
	}

	// Non-admin actor cannot patch system config.
	bobResp := h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123",
	})
	bobResp.expect(t, http.StatusOK)
	bobClient := newJarClient(t)
	h.login(t, bobClient, "bob", "bobpass123")
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"http": map[string]any{"max_body_bytes": 1024}},
	})
	resp.expect(t, http.StatusForbidden)
}

// TestServerCompressionAvailabilityVisibleToNonAdmin proves a member sees the
// administrator's server compression switch without admin access.
func TestServerCompressionAvailabilityVisibleToNonAdmin(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)
	h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123",
	}).expect(t, http.StatusOK)
	bob := newJarClient(t)
	h.login(t, bob, "bob", "bobpass123")
	h.jsonReq(t, bob, http.MethodGet, "/admin/system-config", nil).expect(t, http.StatusForbidden)

	available := func() bool {
		t.Helper()
		resp := h.jsonReq(t, bob, http.MethodGet, "/profile/effective", nil)
		resp.expect(t, http.StatusOK)
		var body struct {
			Available *bool `json:"server_compression_available"`
			Ready     *bool `json:"server_compression_ready"`
		}
		resp.decode(t, &body)
		if body.Available == nil {
			t.Fatal("server_compression_available missing")
		}
		if body.Ready == nil || *body.Ready {
			t.Fatal("server_compression_ready must be present and false without a sidecar")
		}
		return *body.Available
	}
	if !available() {
		t.Fatal("shipped switch should offer server compression")
	}
	h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"compression": map[string]any{"server": map[string]any{"enabled": false}}},
	}).expect(t, http.StatusOK)
	if available() {
		t.Fatal("availability did not follow the administrator switch")
	}
}
