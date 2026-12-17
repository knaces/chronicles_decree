package httpapi_test

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestAdminAccountsCRUDLastAdminAndDeleteSpace(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	adminClient := newJarClient(t)
	adminSess := h.setupAdmin(t, adminClient)
	h.switchToMulti(t, adminClient)

	// Unauthenticated and non-admin access.
	resp := h.jsonReq(t, newRawClient(), http.MethodGet, "/admin/accounts", nil)
	resp.expect(t, http.StatusUnauthorized)
	if e := resp.errorBody(t); e.Code != "unauthorized" {
		t.Fatalf("unauth admin code = %q", e.Code)
	}

	resp = h.jsonReq(t, adminClient, http.MethodGet, "/admin/accounts", nil)
	resp.expect(t, http.StatusOK)
	var list struct {
		Accounts []testAccount `json:"accounts"`
	}
	resp.decode(t, &list)
	if len(list.Accounts) != 1 || list.Accounts[0].ID != adminSess.Account.ID {
		t.Fatalf("accounts = %+v", list.Accounts)
	}

	// Create bob + accept invitation so he can log in and has a space.
	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "is_admin": false,
	})
	resp.expect(t, http.StatusOK)
	var created struct {
		Account testAccount `json:"account"`
	}
	resp.decode(t, &created)
	bobID := created.Account.ID

	resp = h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+bobID+"/invitations", map[string]any{})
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
	bobDir := h.userDir(bobID)
	if _, err := os.Stat(filepath.Join(bobDir, "profile.db")); err != nil {
		t.Fatalf("bob space not created: %v", err)
	}

	// Non-admin cannot read admin routes.
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/admin/accounts", nil)
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("non-admin code = %q", e.Code)
	}

	// Reload bob's revision after invitation acceptance bumped it.
	accountsByID := func() map[string]testAccount {
		r := h.jsonReq(t, adminClient, http.MethodGet, "/admin/accounts", nil)
		r.expect(t, http.StatusOK)
		var l struct {
			Accounts []testAccount `json:"accounts"`
		}
		r.decode(t, &l)
		out := map[string]testAccount{}
		for _, a := range l.Accounts {
			out[a.ID] = a
		}
		return out
	}
	bob := accountsByID()[bobID]

	// PATCH with stale revision -> 409 conflict carrying current.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+bobID, map[string]any{
		"expected_revision": 1,
		"username":          "robert",
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" || len(e.Current) == 0 {
		t.Fatalf("stale patch = %+v", e)
	}
	assertCurrentKeys(t, resp, "username", "is_admin", "active", "has_password", "created_at", "updated_at", "revision")

	// PATCH with current revision succeeds.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+bobID, map[string]any{
		"expected_revision": bob.Revision,
		"username":          "Robert",
	})
	resp.expect(t, http.StatusOK)
	var updated struct {
		Account testAccount `json:"account"`
	}
	resp.decode(t, &updated)
	if updated.Account.Username != "robert" || updated.Account.Revision != bob.Revision+1 {
		t.Fatalf("updated account = %+v", updated.Account)
	}

	// Password reset revokes the target's sessions.
	daveResp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "dave", "is_admin": false,
	})
	daveResp.expect(t, http.StatusOK)
	var dave accountEnvelope
	daveResp.decode(t, &dave)
	invResp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts/"+dave.Account.ID+"/invitations", map[string]any{})
	invResp.expect(t, http.StatusOK)
	var daveInv struct {
		Token string `json:"token"`
	}
	invResp.decode(t, &daveInv)
	daveClient := newJarClient(t)
	acceptResp := h.jsonReq(t, daveClient, http.MethodPost, "/invitations/accept", map[string]any{
		"token": daveInv.Token, "password": "davepassword",
	})
	acceptResp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, daveClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	dave = func() accountEnvelope {
		r := h.jsonReq(t, adminClient, http.MethodGet, "/admin/accounts", nil)
		r.expect(t, http.StatusOK)
		var l struct {
			Accounts []testAccount `json:"accounts"`
		}
		r.decode(t, &l)
		for _, a := range l.Accounts {
			if a.ID == dave.Account.ID {
				return accountEnvelope{Account: a}
			}
		}
		t.Fatalf("dave missing from accounts")
		return accountEnvelope{}
	}()
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+dave.Account.ID, map[string]any{
		"expected_revision": dave.Account.Revision,
		"password":          "resetpass123",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, daveClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)
	daveClient2 := newJarClient(t)
	h.login(t, daveClient2, "dave", "resetpass123")

	// Delete bob: stale revision conflicts and preserves the space directory.
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+bobID, map[string]any{
		"expected_revision": 1,
	})
	resp.expect(t, http.StatusConflict)
	if _, err := os.Stat(bobDir); err != nil {
		t.Fatalf("space dir removed on rejected delete: %v", err)
	}
	// Current revision delete removes space files then the account.
	bob = accountsByID()[bobID]
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+bobID, map[string]any{
		"expected_revision": bob.Revision,
	})
	resp.expect(t, http.StatusOK)
	if _, err := os.Stat(bobDir); !os.IsNotExist(err) {
		t.Fatalf("space dir still exists after delete: %v", err)
	}
	resp = h.jsonReq(t, bobClient, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusUnauthorized)

	// Last active admin cannot be demoted, deactivated, or deleted.
	admin := accountsByID()[adminSess.Account.ID]
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+admin.ID, map[string]any{
		"expected_revision": admin.Revision,
		"is_admin":          false,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/accounts/"+admin.ID, map[string]any{
		"expected_revision": admin.Revision,
		"active":            false,
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+admin.ID, map[string]any{
		"expected_revision": admin.Revision,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("last admin code = %q", e.Code)
	}
}

func TestSystemConfigPatchRestartAndAuthMode(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	adminClient := newJarClient(t)
	h.setupAdmin(t, adminClient)

	resp := h.jsonReq(t, adminClient, http.MethodGet, "/admin/system-config", nil)
	resp.expect(t, http.StatusOK)
	var cfg struct {
		Values   map[string]any `json:"values"`
		Revision int64          `json:"revision"`
	}
	resp.decode(t, &cfg)
	if len(cfg.Values) != 0 || cfg.Revision != 0 {
		t.Fatalf("initial system config = %+v", cfg)
	}

	// Listen change -> restart_required true.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"server": map[string]any{"listen": "127.0.0.1:9999"}},
	})
	resp.expect(t, http.StatusOK)
	var patched struct {
		Values          map[string]any `json:"values"`
		Revision        int64          `json:"revision"`
		RestartRequired bool           `json:"restart_required"`
	}
	resp.decode(t, &patched)
	if !patched.RestartRequired || patched.Revision != 1 {
		t.Fatalf("listen patch = %+v", patched)
	}
	serverTree, _ := patched.Values["server"].(map[string]any)
	if serverTree["listen"] != "127.0.0.1:9999" {
		t.Fatalf("listen value = %v", patched.Values)
	}

	// Stale revision -> 409 conflict carrying current.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"http": map[string]any{"max_body_bytes": 1024}},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" || len(e.Current) == 0 {
		t.Fatalf("system config conflict = %+v", e)
	}
	assertCurrentKeys(t, resp, "values", "revision", "updated_at")

	// Non-listen change -> restart_required false.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 1,
		"patch":             map[string]any{"http": map[string]any{"max_body_bytes": 1024}},
	})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &patched)
	if patched.RestartRequired || patched.Revision != 2 {
		t.Fatalf("http patch = %+v", patched)
	}

	// Schema validation errors -> 400.
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 2,
		"patch":             map[string]any{"nope": true},
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("invalid patch code = %q", e.Code)
	}

	// Multi-mode switch requires every active account to have a password.
	carolResp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "carol", "is_admin": false,
	})
	carolResp.expect(t, http.StatusOK)
	var carol struct {
		Account testAccount `json:"account"`
	}
	carolResp.decode(t, &carol)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 2,
		"patch":             map[string]any{"auth": map[string]any{"mode": "multi"}},
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("multi switch with passwordless account = %q", e.Code)
	}

	// Remove the passwordless account, then switch mode; applies immediately.
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+carol.Account.ID, map[string]any{
		"expected_revision": carol.Account.Revision,
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 2,
		"patch":             map[string]any{"auth": map[string]any{"mode": "multi"}},
	})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &patched)
	if patched.RestartRequired || patched.Revision != 3 {
		t.Fatalf("auth mode patch = %+v", patched)
	}
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if resp.mapBody(t)["mode"] != "multi" {
		t.Fatalf("auth status mode = %v", resp.mapBody(t))
	}

	// Clearing server.listen reverts to shipped default -> restart_required.
	var current struct {
		Values   map[string]any `json:"values"`
		Revision int64          `json:"revision"`
	}
	resp = h.jsonReq(t, adminClient, http.MethodGet, "/admin/system-config", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &current)
	resp = h.jsonReq(t, adminClient, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": current.Revision,
		"clear":             []string{"server.listen"},
	})
	resp.expect(t, http.StatusOK)
	var cleared struct {
		Values          map[string]any `json:"values"`
		Revision        int64          `json:"revision"`
		RestartRequired bool           `json:"restart_required"`
	}
	resp.decode(t, &cleared)
	if !cleared.RestartRequired {
		t.Fatalf("clearing listen should require restart: %+v", cleared)
	}
	if containsKey(cleared.Values, "server") {
		t.Fatalf("server.listen not cleared: %v", cleared.Values)
	}
	if cleared.Revision != current.Revision+1 {
		t.Fatalf("clear revision = %d, want %d", cleared.Revision, current.Revision+1)
	}
}

func containsKey(m map[string]any, key string) bool {
	if _, ok := m[key]; ok {
		return true
	}
	return false
}

// assertCurrentKeys checks that a conflict envelope carries a snake_case
// "current" object with every required key.
func assertCurrentKeys(t *testing.T, resp *apiResponse, keys ...string) {
	t.Helper()
	e := resp.errorBody(t)
	var cur map[string]any
	if err := json.Unmarshal(e.Current, &cur); err != nil {
		t.Fatalf("decode conflict current %s: %v", string(e.Current), err)
	}
	for _, key := range keys {
		if _, ok := cur[key]; !ok {
			t.Fatalf("conflict current missing %q: %s", key, string(e.Current))
		}
	}
	// Any PascalCase/Go field name would mean missing json tags.
	for key := range cur {
		if key != "" && key[0] >= 'A' && key[0] <= 'Z' {
			t.Fatalf("conflict current leaked Go field name %q: %s", key, string(e.Current))
		}
	}
}
