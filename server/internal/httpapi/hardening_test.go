package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/storage"
)

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

func TestTransparentAccessRefreshOnSessionRoutes(t *testing.T) {
	clk := &testClock{now: time.Now()}
	policy := auth.Policy{
		AccessTTL:         15 * time.Minute,
		RefreshTTL:        30 * 24 * time.Hour,
		Grace:             30 * time.Second,
		GraceSet:          true,
		PasswordMinLength: 8,
		PBKDF2Iterations:  500,
	}
	h := newHarness(t, harnessOptions{clock: clk.Now, authPolicy: &policy})
	client := newRawClient()
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusOK)
	original := cookieValues(resp)

	clk.Advance(16 * time.Minute)
	// Expired access token + valid refresh cookie resumes transparently.
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(original),
	})
	resp.expect(t, http.StatusOK)
	rotated := cookieValues(resp)
	if rotated["cd_access"] == "" || rotated["cd_access"] == original["cd_access"] {
		t.Fatal("transparent refresh did not issue a new access token")
	}
	if rotated["cd_refresh"] == "" || rotated["cd_refresh"] == original["cd_refresh"] {
		t.Fatal("transparent refresh did not rotate the refresh token")
	}
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(rotated),
	})
	resp.expect(t, http.StatusOK)

	// Previous refresh token replays within grace via the explicit refresh
	// endpoint and returns the same winning credential.
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(original, "cd_refresh", "cd_device"),
	})
	resp.expect(t, http.StatusOK)
	replayed := cookieValues(resp)
	if replayed["cd_refresh"] != rotated["cd_refresh"] {
		t.Fatal("grace replay did not return the winning refresh credential")
	}
	// After grace the old token is revoked and rejected.
	clk.Advance(31 * time.Second)
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(original, "cd_refresh", "cd_device"),
	})
	resp.expect(t, http.StatusUnauthorized)
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", map[string]string{
		"Cookie": cookieHeader(rotated, "cd_refresh", "cd_device"),
	})
	resp.expect(t, http.StatusUnauthorized)

	// Invalid refresh with expired access clears cookies and returns 401.
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": "cd_access=" + original["cd_access"] + "; cd_refresh=bad; cd_device=" + original["cd_device"],
	})
	resp.expect(t, http.StatusUnauthorized)
	if cleared := rawSetCookies(resp); !strings.Contains(cleared, "cd_access=;") {
		t.Fatalf("failed transparent refresh did not clear cookies: %s", cleared)
	}

	// Device mismatch on transparent refresh is 403 and revokes the family.
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/login", map[string]any{
		"username": "admin", "password": "password123",
	})
	resp.expect(t, http.StatusOK)
	loginCookies := cookieValues(resp)
	clk.Advance(16 * time.Minute)
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": cookieHeader(loginCookies, "cd_access", "cd_refresh") + "; cd_device=wrong",
	})
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("device mismatch code = %q", e.Code)
	}
	resp = h.request(t, client, http.MethodGet, "/account", nil, "", map[string]string{
		"Cookie": fmtCookieHeader(loginCookies),
	})
	resp.expect(t, http.StatusUnauthorized)

	// Signal drift still applies the step-up gate after a transparent refresh.
	driftPolicy := policy
	h2 := newHarness(t, harnessOptions{clock: clk.Now, authPolicy: &driftPolicy})
	agentA := map[string]string{"User-Agent": "AgentA/1.0"}
	agentB := map[string]string{"User-Agent": "AgentB/2.0"}
	resp = h2.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	}, agentA)
	resp.expect(t, http.StatusOK)
	driftCookies := cookieValues(resp)
	clk.Advance(16 * time.Minute)
	resp = h2.request(t, client, http.MethodGet, "/account", nil, "", mergeHeaders([]map[string]string{agentB, {
		"Cookie": fmtCookieHeader(driftCookies),
	}}))
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "step_up_required" {
		t.Fatalf("drift after transparent refresh code = %q", e.Code)
	}
}

func TestStepUpSpaceLessAndSpaceOpenFailures503(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)

	// Corrupt profile database: session routes return typed 503, step-up
	// still succeeds because it is space-less.
	userDir := h.userDir(sess.Account.ID)
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		t.Fatalf("mkdir user dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(userDir, "profile.db"), []byte("not a sqlite database"), 0o644); err != nil {
		t.Fatalf("write corrupt db: %v", err)
	}
	resp := h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusServiceUnavailable)
	if e := resp.errorBody(t); e.Code != "busy" {
		t.Fatalf("space open failure code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/step-up", map[string]any{
		"password": "password123",
	})
	resp.expect(t, http.StatusOK)
	var step struct {
		StepUp bool `json:"step_up"`
	}
	resp.decode(t, &step)
	if !step.StepUp {
		t.Fatal("step-up did not rebind space-less session")
	}

	// Secret key failure also maps to 503.
	if err := os.Remove(filepath.Join(userDir, "profile.db")); err != nil {
		t.Fatalf("remove corrupt db: %v", err)
	}
	if err := os.WriteFile(filepath.Join(userDir, "secret.key"), []byte("short"), 0o600); err != nil {
		t.Fatalf("write bad key: %v", err)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusServiceUnavailable)
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/step-up", map[string]any{
		"password": "password123",
	})
	resp.expect(t, http.StatusOK)
	if err := os.Remove(filepath.Join(userDir, "secret.key")); err != nil {
		t.Fatalf("remove bad key: %v", err)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
}

func TestTrustedProxyConfigAndBehavior(t *testing.T) {
	// Trusted forwarded proto marks cookies Secure and forwarded XFF makes a
	// trusted proxy's client non-loopback.
	h := newHarness(t, harnessOptions{overrides: map[string]any{
		"http.trusted_proxies": []any{"127.0.0.1/32"},
	}})
	client := newRawClient()
	resp := h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	}, map[string]string{"X-Forwarded-Proto": "https"})
	resp.expect(t, http.StatusOK)
	if setCookies := rawSetCookies(resp); !strings.Contains(setCookies, "Secure") {
		t.Fatalf("trusted X-Forwarded-Proto did not set Secure cookies: %s", setCookies)
	}
	// Forwarded client IP is trusted and resolved as non-loopback, so setup
	// from that client is refused.
	resp = h.jsonReq(t, newRawClient(), http.MethodPost, "/auth/setup", map[string]any{
		"username": "second", "password": "password123",
	}, map[string]string{"X-Forwarded-For": "203.0.113.9"})
	resp.expect(t, http.StatusForbidden)
	if e := resp.errorBody(t); e.Code != "forbidden" {
		t.Fatalf("forwarded setup code = %q", e.Code)
	}

	// Untrusted peer ignores X-Forwarded-Proto.
	untrusted := newHarness(t, harnessOptions{})
	resp = untrusted.jsonReq(t, newRawClient(), http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "password123",
	}, map[string]string{"X-Forwarded-Proto": "https"})
	resp.expect(t, http.StatusOK)
	if setCookies := rawSetCookies(resp); strings.Contains(setCookies, "Secure") {
		t.Fatalf("untrusted forwarded proto set Secure cookies: %s", setCookies)
	}

	// Config patch validates proxy entries and marks restart-required.
	admin := newJarClient(t)
	h2 := newHarness(t, harnessOptions{})
	h2.setupAdmin(t, admin)
	resp = h2.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"http": map[string]any{"trusted_proxies": []any{"not-an-ip"}}},
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("invalid trusted proxy code = %q", e.Code)
	}
	resp = h2.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"http": map[string]any{"trusted_proxies": []any{"127.0.0.1/32"}}},
	})
	resp.expect(t, http.StatusOK)
	var patched struct {
		RestartRequired bool `json:"restart_required"`
	}
	resp.decode(t, &patched)
	if !patched.RestartRequired {
		t.Fatalf("trusted proxies patch should require restart: %s", string(resp.Body))
	}
}

func TestAccountDeleteRefusesBusySpaceAndPreservesFiles(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	adminClient := newJarClient(t)
	h.setupAdmin(t, adminClient)
	h.switchToMulti(t, adminClient)
	resp := h.jsonReq(t, adminClient, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "is_admin": false,
	})
	resp.expect(t, http.StatusOK)
	var created accountEnvelope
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

	// Pin bob's space; delete must refuse with 409 busy and keep files/account.
	_, release, err := h.spaces.BeginUse(context.Background(), bobID)
	if err != nil {
		t.Fatalf("BeginUse bob: %v", err)
	}
	reloadBob := func() testAccount {
		r := h.jsonReq(t, adminClient, http.MethodGet, "/admin/accounts", nil)
		r.expect(t, http.StatusOK)
		var list struct {
			Accounts []testAccount `json:"accounts"`
		}
		r.decode(t, &list)
		for _, a := range list.Accounts {
			if a.ID == bobID {
				return a
			}
		}
		t.Fatal("bob missing")
		return testAccount{}
	}
	bob := reloadBob()
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+bobID, map[string]any{
		"expected_revision": bob.Revision,
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "busy" {
		t.Fatalf("busy delete code = %q", e.Code)
	}
	if _, err := os.Stat(bobDir); err != nil {
		t.Fatalf("busy delete removed files: %v", err)
	}
	if again := reloadBob(); again.ID != bobID {
		t.Fatal("busy delete removed account")
	}
	release()
	bob = reloadBob()
	resp = h.jsonReq(t, adminClient, http.MethodDelete, "/admin/accounts/"+bobID, map[string]any{
		"expected_revision": bob.Revision,
	})
	resp.expect(t, http.StatusOK)
	if _, err := os.Stat(bobDir); !os.IsNotExist(err) {
		t.Fatalf("space dir still exists after delete: %v", err)
	}
}

func TestAdminSecurityOperationsAudited(t *testing.T) {
	h := newHarness(t, harnessOptions{companionEnabled: true})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)

	resp := h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 0,
		"patch":             map[string]any{"server": map[string]any{"listen": "127.0.0.1:23456"}},
	})
	resp.expect(t, http.StatusOK)
	// auth.mode patch also recorded; only admin exists and has a password.
	resp = h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 1,
		"patch":             map[string]any{"auth": map[string]any{"mode": "multi"}},
	})
	resp.expect(t, http.StatusOK)

	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/backups", nil)
	resp.expect(t, http.StatusOK)
	var backupResp struct {
		Backup struct {
			Name string `json:"name"`
		} `json:"backup"`
	}
	resp.decode(t, &backupResp)
	name := backupResp.Backup.Name
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/backups/"+name+"/restore", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, admin, http.MethodDelete, "/admin/backups/"+name, nil)
	resp.expect(t, http.StatusOK)

	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/restart", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/relisten", nil)
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/companion/stop", nil)
	resp.expect(t, http.StatusOK)

	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/audit?limit=200", nil)
	resp.expect(t, http.StatusOK)
	var audit struct {
		Events []struct {
			Event  string         `json:"event"`
			Detail map[string]any `json:"detail"`
		} `json:"events"`
	}
	resp.decode(t, &audit)
	seen := map[string]int{}
	for _, ev := range audit.Events {
		seen[ev.Event]++
		data, _ := json.Marshal(ev.Detail)
		if strings.Contains(string(data), "23456") {
			t.Fatalf("audit event %s leaked config value: %s", ev.Event, data)
		}
	}
	for _, want := range []string{
		"system_config_patched", "backup_created", "restore_staged", "backup_deleted",
		"restart_requested", "relisten_requested", "companion_controlled",
	} {
		if seen[want] == 0 {
			t.Errorf("missing audit event %q (seen=%v)", want, seen)
		}
	}
	if seen["system_config_patched"] < 2 {
		t.Errorf("system_config_patched events = %d, want >=2", seen["system_config_patched"])
	}
}

func TestSystemConfigRuntimeEffectsAndAtomicAuthMode(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	h.setupAdmin(t, admin)

	patch := func(rev int64, body map[string]any) *apiResponse {
		t.Helper()
		return h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
			"expected_revision": rev,
			"patch":             body,
		})
	}
	var out struct {
		Values          map[string]any `json:"values"`
		Revision        int64          `json:"revision"`
		RestartRequired bool           `json:"restart_required"`
	}

	resp := patch(0, map[string]any{"auth": map[string]any{"access_ttl_seconds": 600}})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	if !out.RestartRequired {
		t.Fatalf("auth policy patch should require restart: %+v", out)
	}
	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusOK)
	var status struct {
		RestartReasons []string `json:"restart_reasons"`
	}
	resp.decode(t, &status)
	if !containsString(status.RestartReasons, "auth") {
		t.Fatalf("status reasons = %v, want auth", status.RestartReasons)
	}

	resp = patch(1, map[string]any{"companion": map[string]any{"interval_seconds": 30}})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	if !out.RestartRequired {
		t.Fatalf("companion patch should require restart: %+v", out)
	}
	resp = h.jsonReq(t, admin, http.MethodGet, "/admin/status", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &status)
	if !containsString(status.RestartReasons, "companion") {
		t.Fatalf("status reasons = %v, want companion", status.RestartReasons)
	}

	// Live keys do not require restart.
	resp = patch(2, map[string]any{"http": map[string]any{"max_body_bytes": 1024}})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	if out.RestartRequired {
		t.Fatalf("http.max_body_bytes should be live: %+v", out)
	}
	resp = patch(3, map[string]any{"compression": map[string]any{"server": map[string]any{"max_per_scan": 2}}})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	if out.RestartRequired {
		t.Fatalf("compression.server policy should be live: %+v", out)
	}
	resp = patch(4, map[string]any{"auth": map[string]any{"mode": "single"}})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &out)
	if out.RestartRequired {
		t.Fatalf("auth.mode should apply live: %+v", out)
	}

	// Atomic CanSwitchToMulti inside the patch transaction: a passwordless
	// account blocks the mode switch and leaves config untouched.
	resp = h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "carol", "is_admin": false,
	})
	resp.expect(t, http.StatusOK)
	resp = patch(5, map[string]any{"auth": map[string]any{"mode": "multi"}})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("passwordless mode switch code = %q", e.Code)
	}
	resp = h.jsonReq(t, admin, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	if mode := resp.mapBody(t)["mode"]; mode != "single" {
		t.Fatalf("mode after rejected switch = %v", mode)
	}
}

func TestStaleConfigKeysHTTPRejectAndClear(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin := newJarClient(t)
	sess := h.setupAdmin(t, admin)
	resp := h.jsonReq(t, admin, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)

	// Inject a stale profile key under a valid section.
	sp, release, err := h.spaces.BeginUse(context.Background(), sess.Account.ID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	snap, err := sp.Profile.Get(context.Background())
	if err != nil {
		release()
		t.Fatalf("Profile.Get: %v", err)
	}
	gen, _ := snap.Values["generation"].(map[string]any)
	if gen == nil {
		gen = map[string]any{}
	}
	gen["stale_key"] = true
	if err := sp.DB.Write(context.Background(), func(tx storage.Tx) error {
		data, _ := json.Marshal(snap.Values)
		_, err := tx.Exec(context.Background(), `UPDATE profile_config SET data_json = ?, revision = revision + 1 WHERE id = 1`, string(data))
		return err
	}); err != nil {
		release()
		t.Fatalf("inject stale profile key: %v", err)
	}
	staleSnap, err := sp.Profile.Get(context.Background())
	release()
	if err != nil {
		t.Fatalf("Profile.Get after inject: %v", err)
	}
	resp = h.jsonReq(t, admin, http.MethodGet, "/profile/effective", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("stale effective code = %q", e.Code)
	}
	resp = h.jsonReq(t, admin, http.MethodGet, "/profile/config", nil)
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, admin, http.MethodPatch, "/profile/config", map[string]any{
		"expected_revision": staleSnap.Revision,
		"clear":             []string{"generation.stale_key"},
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, admin, http.MethodGet, "/profile/effective", nil)
	resp.expect(t, http.StatusOK)

	// Inject a stale system config row: strict reads reject it, admin patch
	// can still clear it.
	if err := h.sysDB.Write(context.Background(), func(tx storage.Tx) error {
		_, err := tx.Exec(context.Background(), `INSERT INTO system_config (key, value_json, created_at, updated_at, revision) VALUES ('auth.stale', 'true', 1, 1, 7)`)
		return err
	}); err != nil {
		t.Fatalf("inject stale system key: %v", err)
	}
	resp = h.jsonReq(t, admin, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config", map[string]any{
		"expected_revision": 7,
		"clear":             []string{"auth.stale"},
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, admin, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
}

func TestSharedFileCacheHeadersAndNameValidation(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	resp := h.jsonReq(t, client, http.MethodGet, "/account", nil)
	resp.expect(t, http.StatusOK)
	sharedDir := filepath.Join(h.dataDir, "shared")
	if err := os.MkdirAll(sharedDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sharedDir, "notes.md"), []byte("shared"), 0o644); err != nil {
		t.Fatal(err)
	}
	resp = h.request(t, client, http.MethodGet, "/shared-files/notes.md", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if string(resp.Body) != "shared" {
		t.Fatalf("shared file body = %q", string(resp.Body))
	}
	if cc := resp.Header.Get("Cache-Control"); !strings.Contains(cc, "private") || !strings.Contains(cc, "no-store") {
		t.Fatalf("shared file Cache-Control = %q", cc)
	}
	resp = h.request(t, client, http.MethodGet, "/shared-files/bad:name.md", nil, "", nil)
	resp.expect(t, http.StatusBadRequest)
	resp = h.request(t, client, http.MethodGet, "/shared-files/CON.md", nil, "", nil)
	resp.expect(t, http.StatusBadRequest)
	if cc := resp.Header.Get("Cache-Control"); !strings.Contains(cc, "private") || !strings.Contains(cc, "no-store") {
		t.Fatalf("shared error Cache-Control = %q", cc)
	}
}
