package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/storage"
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

func TestSingleModePasswordlessSetupLoopbackAutoEnter(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)

	resp := h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	status := resp.mapBody(t)
	if status["mode"] != "single" || status["has_accounts"] != false || status["setup_allowed"] != true || status["authenticated"] != false {
		t.Fatalf("fresh single status = %v", status)
	}

	// Single setup accepts a username-only body and creates a passwordless admin.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": "local"})
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)
	if sess.Account.Username != "local" || !sess.Account.IsAdmin || !sess.Account.Active || sess.Account.HasPassword {
		t.Fatalf("passwordless setup account = %+v", sess.Account)
	}
	for _, name := range []string{"cd_access", "cd_refresh", "cd_device"} {
		if cookieValues(resp)[name] == "" {
			t.Fatalf("passwordless setup missing cookie %s", name)
		}
	}
	var designated string
	if err := h.sysDB.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT single_account_id FROM auth_state WHERE id = 1`).Scan(&designated)
	}); err != nil {
		t.Fatalf("read auth_state: %v", err)
	}
	if designated != sess.Account.ID {
		t.Fatalf("single_account_id = %q, want %q", designated, sess.Account.ID)
	}

	// A fresh loopback client without cookies auto-enters via /auth/status with
	// a real session family + cookies.
	fresh := newJarClient(t)
	resp = h.jsonReq(t, fresh, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	body := resp.mapBody(t)
	if body["authenticated"] != true || body["mode"] != "single" || body["single_account_id"] != sess.Account.ID {
		t.Fatalf("auto-enter status = %v", body)
	}
	acct, _ := body["account"].(map[string]any)
	if acct == nil || acct["id"] != sess.Account.ID {
		t.Fatalf("auto-enter status account = %v", body["account"])
	}
	if cookieValues(resp)["cd_access"] == "" || cookieValues(resp)["cd_refresh"] == "" || cookieValues(resp)["cd_device"] == "" {
		t.Fatalf("auto-enter status did not set session cookies: %s", rawSetCookies(resp))
	}
	resp = h.jsonReq(t, fresh, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Session route auto-enter also works when no session cookies are sent.
	raw := newRawClient()
	resp = h.jsonReq(t, raw, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	autoCookies := cookieValues(resp)
	if autoCookies["cd_access"] == "" || autoCookies["cd_refresh"] == "" {
		t.Fatalf("/account auto-enter missing cookies: %s", rawSetCookies(resp))
	}
	resp = h.request(t, raw, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusOK)
	var families int64
	if err := h.sysDB.Read(context.Background(), func(tx storage.Tx) error {
		return tx.QueryRow(context.Background(), `SELECT COUNT(*) FROM session_family WHERE account_id = ? AND revoked_at = 0`, sess.Account.ID).Scan(&families)
	}); err != nil {
		t.Fatalf("count families: %v", err)
	}
	if families < 3 {
		t.Fatalf("active session families = %d, want >= 3 (setup + status + account auto-enter)", families)
	}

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

	// Logout revokes the family; the next loopback request re-enters with a
	// fresh session and cookies.
	resp = h.request(t, raw, http.MethodPost, "/auth/logout", []byte(`{}`), "application/json", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusOK)
	resp = h.request(t, raw, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(autoCookies),
	})
	resp.expect(t, http.StatusOK)
	reentered := cookieValues(resp)
	if reentered["cd_refresh"] == "" || reentered["cd_refresh"] == autoCookies["cd_refresh"] {
		t.Fatalf("auto-enter after logout did not issue fresh credentials: %s", rawSetCookies(resp))
	}
}

func TestMultiModeSetupRequiresPasswordAndInvitationsWork(t *testing.T) {
	h := newHarness(t, harnessOptions{systemConfig: map[string]any{
		"auth": map[string]any{"mode": "multi"},
	}})
	adminClient := newJarClient(t)

	resp := h.jsonReq(t, adminClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if mode := resp.mapBody(t)["mode"]; mode != "multi" {
		t.Fatalf("mode = %v", mode)
	}
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/auth/setup", map[string]any{"username": "admin"})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("multi setup without password code = %q", e.Code)
	}
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusOK)
	var adminSess testSession
	resp.decode(t, &adminSess)
	if !adminSess.Account.HasPassword {
		t.Fatalf("multi setup account = %+v", adminSess.Account)
	}

	resp = h.jsonReq(t, adminClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if body := resp.mapBody(t); body["single_account_id"] != nil {
		t.Fatalf("multi status exposes single_account_id: %v", body)
	}

	// Invitation flow works in multi mode.
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "is_admin": false})
	resp.expect(t, http.StatusOK)
	var created struct {
		Account testAccount `json:"account"`
	}
	resp.decode(t, &created)
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+created.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &inv)
	bobClient := newJarClient(t)
	resp = h.jsonReq(t, bobClient, http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
}

func TestSingleToMultiRejectionAndRemediation(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": "local"})
	resp.expect(t, http.StatusOK)
	var sess testSession
	resp.decode(t, &sess)

	// Passwordless single admin blocks multi mode; config stays single.
	resp = h.patchAuthMode(t, client, "multi", "")
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" || !strings.Contains(e.Error, "no password") {
		t.Fatalf("passwordless switch error = %+v", e)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if mode := resp.mapBody(t)["mode"]; mode != "single" {
		t.Fatalf("mode after rejected switch = %v", mode)
	}

	// Remediation: the passwordless single admin sets an initial password
	// without a current password.
	resp = h.jsonReq(t, client, http.MethodPost, "/account/password", map[string]any{
		"current_password": "", "new_password": "localpass1",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	client = newJarClient(t)
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/login", map[string]any{
		"username": "local", "password": "localpass1",
	})
	resp.expect(t, http.StatusOK)

	resp = h.patchAuthMode(t, client, "multi", "")
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if mode := resp.mapBody(t)["mode"]; mode != "multi" {
		t.Fatalf("mode after remediation switch = %v", mode)
	}
	// Multi invitations now work.
	resp = h.jsonReq(t, client, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "is_admin": false})
	resp.expect(t, http.StatusOK)
	var created struct {
		Account testAccount `json:"account"`
	}
	resp.decode(t, &created)
	resp = h.jsonReq(t, client, http.MethodPost, "/admin/accounts/"+created.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &inv)
	bob := newJarClient(t)
	resp = h.jsonReq(t, bob, http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
}

func TestMultiToSingleSelectionRevocationDormantRestore(t *testing.T) {
	h := newHarness(t, harnessOptions{systemConfig: map[string]any{
		"auth": map[string]any{"mode": "multi"},
	}})
	adminClient := newJarClient(t)
	adminSess := h.setupAdmin(t, adminClient)

	// Bob: active passworded account with a space.
	resp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "is_admin": false})
	resp.expect(t, http.StatusOK)
	var bobAcct accountEnvelope
	resp.decode(t, &bobAcct)
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+bobAcct.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var bobInv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &bobInv)
	bobClient := newJarClient(t)
	resp = h.jsonReq(t, bobClient, http.MethodPost, "/invitations/accept", map[string]any{
		"token": bobInv.Token, "password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	bobDir := h.userDir(bobAcct.Account.ID)
	if _, err := os.Stat(filepath.Join(bobDir, "profile.db")); err != nil {
		t.Fatalf("bob space not created: %v", err)
	}

	// Carol: passwordless active account with a pending invitation.
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{"username": "carol", "is_admin": false})
	resp.expect(t, http.StatusOK)
	var carolAcct accountEnvelope
	resp.decode(t, &carolAcct)
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+carolAcct.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var carolInv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &carolInv)

	// Invalid selections fail atomically: config revision stays unchanged and
	// bob's session remains active.
	beforeRev := h.systemConfigRevision(t, adminClient)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": beforeRev,
		"patch":             map[string]any{"auth": map[string]any{"mode": "single"}},
	})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": beforeRev,
		"patch":             map[string]any{"auth": map[string]any{"mode": "single"}},
		"single_account_id": bobAcct.Account.ID,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": beforeRev,
		"patch":             map[string]any{"auth": map[string]any{"mode": "single"}},
		"single_account_id": "missing-account",
	})
	resp.expect(t, http.StatusConflict)
	if got := h.systemConfigRevision(t, adminClient); got != beforeRev {
		t.Fatalf("failed switch changed config revision: %d != %d", got, beforeRev)
	}
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Select the admin: other sessions are revoked; bob/carol become dormant.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": beforeRev,
		"patch":             map[string]any{"auth": map[string]any{"mode": "single"}},
		"single_account_id": adminSess.Account.ID,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	status := resp.mapBody(t)
	if status["mode"] != "single" || status["single_account_id"] != adminSess.Account.ID || status["authenticated"] != true {
		t.Fatalf("single status after switch = %v", status)
	}
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	resp = h.jsonReq(t, bobClient, http.MethodPost, "/auth/login", map[string]any{
		"username": "bob", "password": "bobpassword",
	})
	resp.expect(t, http.StatusUnauthorized)
	// Pending invitation for a dormant account cannot be accepted in single.
	resp = h.jsonReq(t, newJarClient(t), http.MethodPost, "/invitations/accept", map[string]any{
		"token": carolInv.Token, "password": "carolpassword",
	})
	resp.expect(t, http.StatusForbidden)
	if _, err := os.Stat(filepath.Join(bobDir, "profile.db")); err != nil {
		t.Fatalf("dormant space data removed: %v", err)
	}
	// Dormant accounts and pending invitation records remain.
	var bobExists, invitationCount int64
	if err := h.sysDB.Read(context.Background(), func(tx storage.Tx) error {
		if err := tx.QueryRow(context.Background(), `SELECT COUNT(*) FROM account WHERE id = ?`, bobAcct.Account.ID).Scan(&bobExists); err != nil {
			return err
		}
		return tx.QueryRow(context.Background(), `SELECT COUNT(*) FROM invitation WHERE account_id = ? AND accepted_at = 0`, carolAcct.Account.ID).Scan(&invitationCount)
	}); err != nil {
		t.Fatalf("read dormant rows: %v", err)
	}
	if bobExists != 1 || invitationCount != 1 {
		t.Fatalf("dormant rows = bob %d carol invites %d, want 1/1", bobExists, invitationCount)
	}

	// Switching back multi restores normal access and the dormant invitation.
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/admin/system-config", nil)
	resp.expect(t, http.StatusOK)
	var cfg struct {
		Revision int64 `json:"revision"`
	}
	resp.decode(t, &cfg)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": cfg.Revision,
		"patch":             map[string]any{"auth": map[string]any{"mode": "multi"}},
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if status := resp.mapBody(t); status["mode"] != "multi" {
		t.Fatalf("status after returning to multi = %v", status)
	}
	resp = h.jsonReq(t, bobClient, http.MethodPost, "/auth/login", map[string]any{
		"username": "bob", "password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	carolClient := newJarClient(t)
	resp = h.jsonReq(t, carolClient, http.MethodPost, "/invitations/accept", map[string]any{
		"token": carolInv.Token, "password": "carolpassword",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, carolClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Selecting another active admin revokes the caller's session while the
	// selected admin keeps working.
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{"username": "dave", "is_admin": true})
	resp.expect(t, http.StatusOK)
	var daveAcct accountEnvelope
	resp.decode(t, &daveAcct)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+daveAcct.Account.ID, map[string]any{
		"expected_revision": daveAcct.Account.Revision,
		"password":          "davepass123",
	})
	resp.expect(t, http.StatusOK)
	daveClient := newJarClient(t)
	resp = h.jsonReq(t, daveClient, http.MethodPost, "/auth/login", map[string]any{
		"username": "dave", "password": "davepass123",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": cfg.Revision + 1,
		"patch":             map[string]any{"auth": map[string]any{"mode": "single"}},
		"single_account_id": daveAcct.Account.ID,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	resp = h.jsonReq(t, daveClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
}

func TestSingleModeAdminGuardsAndInvitationGating(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	adminClient := newJarClient(t)
	resp := h.jsonReq(t, adminClient, http.MethodPost, "/auth/setup", map[string]any{"username": "local"})
	resp.expect(t, http.StatusOK)
	var adminSess testSession
	resp.decode(t, &adminSess)

	// A second active admin does not allow demoting/deactivating/deleting the
	// designated single-mode admin.
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{"username": "extra", "is_admin": true})
	resp.expect(t, http.StatusOK)
	var extra accountEnvelope
	resp.decode(t, &extra)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+extra.Account.ID, map[string]any{
		"expected_revision": extra.Account.Revision,
		"is_admin":          false,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+extra.Account.ID, map[string]any{
		"expected_revision": extra.Account.Revision + 1,
		"is_admin":          true,
	})
	resp.expect(t, http.StatusOK)

	accountsResp := h.jsonReq(t, adminClient, http.MethodGet, "/admin/accounts", nil)
	accountsResp.expect(t, http.StatusOK)
	var list struct {
		Accounts []testAccount `json:"accounts"`
	}
	accountsResp.decode(t, &list)
	adminAcc := testAccount{}
	for _, a := range list.Accounts {
		if a.ID == adminSess.Account.ID {
			adminAcc = a
		}
	}
	if adminAcc.ID == "" {
		t.Fatal("designated admin missing from account list")
	}
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+adminAcc.ID, map[string]any{
		"expected_revision": adminAcc.Revision,
		"is_admin":          false,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); !strings.Contains(e.Error, "single-mode admin") {
		t.Fatalf("demote designated error = %+v", e)
	}
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+adminAcc.ID, map[string]any{
		"expected_revision": adminAcc.Revision,
		"active":            false,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+adminAcc.ID, map[string]any{
		"expected_revision": adminAcc.Revision,
	})
	resp.expect(t, http.StatusConflict)

	// Non-designated accounts cannot be invited in single mode; the designated
	// passwordless admin can be invited (acceptance sets its password).
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+extra.Account.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("non-designated invite code = %q", e.Code)
	}
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+adminAcc.ID+"/invitations", map[string]any{})
	resp.expect(t, http.StatusOK)
	var inv struct {
		Token string `json:"token"`
	}
	resp.decode(t, &inv)
	resp = h.jsonReq(t, newJarClient(t), http.MethodPost, "/invitations/accept", map[string]any{
		"token": inv.Token, "password": "localpass1",
	})
	resp.expect(t, http.StatusOK)
}

func TestSystemConfigPatchRequiresAdminActor(t *testing.T) {
	h := newHarness(t, harnessOptions{systemConfig: map[string]any{
		"auth": map[string]any{"mode": "multi"},
	}})
	adminClient := newJarClient(t)
	h.setupAdmin(t, adminClient)
	resp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "is_admin": false})
	resp.expect(t, http.StatusOK)
	var bob accountEnvelope
	resp.decode(t, &bob)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+bob.Account.ID, map[string]any{
		"expected_revision": bob.Account.Revision,
		"password":          "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	bobClient := newJarClient(t)
	resp = h.jsonReq(t, bobClient, http.MethodPost, "/auth/login", map[string]any{
		"username": "bob", "password": "bobpassword",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, bobClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"auth": map[string]any{"mode": "single"}},
		"single_account_id": bob.Account.ID,
	})
	resp.expect(t, http.StatusForbidden)
}

// systemConfigRevision returns the current admin system-config revision.
func (h *testHarness) systemConfigRevision(t *testing.T, client *http.Client) int64 {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/admin/system-config", nil)
	resp.expect(t, http.StatusOK)
	var cfg struct {
		Revision int64 `json:"revision"`
	}
	resp.decode(t, &cfg)
	return cfg.Revision
}
