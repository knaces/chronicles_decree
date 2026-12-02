package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/auth"
	"chronicles-decree/server/src/backup"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/space"
	"chronicles-decree/server/src/storage"
)

type authStack struct {
	server *httptest.Server
	system *storage.SystemStore
	auth   *auth.Manager
	spaces *space.Manager
}

func newAuthStack(t *testing.T) *authStack {
	t.Helper()
	return newAuthStackWithDefaults(t, defaults.Defaults{})
}

// newAuthStackWithDefaults mounts the production topology with the given
// shipped catalog, so tests can pin global routes against real app defaults.
func newAuthStackWithDefaults(t *testing.T, appDefaults defaults.Defaults) *authStack {
	t.Helper()
	data := t.TempDir()
	system, err := storage.OpenSystem(data)
	if err != nil {
		t.Fatalf("system: %v", err)
	}
	authMgr := auth.New(system)
	spaces := space.NewManager(data, "", "", appDefaults, api.NewClient())
	mux := http.NewServeMux()
	httpapi.MountGlobal(mux, httpapi.GlobalDeps{
		System: system, Auth: authMgr, Spaces: spaces, Backups: backup.New(data),
		Defaults: appDefaults, StaticRoot: t.TempDir(),
		Version: "test", Listen: "127.0.0.1", Port: 8080,
	})
	ts := httptest.NewServer(mux)
	stack := &authStack{server: ts, system: system, auth: authMgr, spaces: spaces}
	t.Cleanup(func() {
		ts.Close()
		spaces.Close(context.Background())
		_ = system.Close()
	})
	return stack
}

func newJarClient(t *testing.T) *http.Client {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &http.Client{Jar: jar}
}

func authJSON(t *testing.T, client *http.Client, method, url, body string) (*http.Response, map[string]any) {
	t.Helper()
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	req, err := http.NewRequest(method, url, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if res.StatusCode != http.StatusNoContent {
		_ = json.NewDecoder(res.Body).Decode(&out)
	}
	res.Body.Close()
	return res, out
}

func TestAuthSetupLoginAndAdmin(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	client := newJarClient(t)

	res, body := authJSON(t, client, http.MethodGet, stack.server.URL+"/auth/status", "")
	if res.StatusCode != http.StatusOK || body["setup_required"] != true {
		t.Fatalf("status = %d %+v", res.StatusCode, body)
	}

	res, _ = authJSON(t, client, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"admin","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	// Multiuser now requires a session; setup logs the first admin in.
	res, _ = authJSON(t, client, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("authenticated user = %d", res.StatusCode)
	}
	res, _ = authJSON(t, client, http.MethodGet, stack.server.URL+"/users", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("admin users = %d", res.StatusCode)
	}
	_, usersBody := authJSON(t, client, http.MethodGet, stack.server.URL+"/users", "")
	users, _ := usersBody["users"].([]any)
	if len(users) == 0 {
		t.Fatal("users list empty")
	}
	first, _ := users[0].(map[string]any)
	if first["password_set"] != true || first["primary"] != nil {
		t.Fatalf("first user = %v", first)
	}

	res, _ = authJSON(t, client, http.MethodPost, stack.server.URL+"/users",
		`{"username":"bob","password":"password123","role":"user"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create user = %d", res.StatusCode)
	}
	if _, err := stack.spaces.Get(context.Background(), 2); err != nil {
		t.Fatalf("bob space: %v", err)
	}

	bob := newJarClient(t)
	res, _ = authJSON(t, bob, http.MethodPost, stack.server.URL+"/auth/login",
		`{"username":"bob","password":"password123"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("bob login = %d", res.StatusCode)
	}
	res, _ = authJSON(t, bob, http.MethodGet, stack.server.URL+"/users", "")
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("bob users = %d, want 403", res.StatusCode)
	}
	res, _ = authJSON(t, bob, http.MethodPost, stack.server.URL+"/auth/logout", "")
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("logout = %d", res.StatusCode)
	}
	res, _ = authJSON(t, bob, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("after logout = %d, want 401", res.StatusCode)
	}
}

func TestSingleModeAutologin(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	client := newJarClient(t)
	res, _ := authJSON(t, client, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"local","password":"","mode":"single"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	// No cookie: passwordless single mode resolves the implicit account.
	fresh := newJarClient(t)
	res, status := authJSON(t, fresh, http.MethodGet, stack.server.URL+"/auth/status", "")
	if res.StatusCode != http.StatusOK || status["authenticated"] != true || status["autologin"] != true {
		t.Fatalf("passwordless status = %d %+v", res.StatusCode, status)
	}
	res, _ = authJSON(t, fresh, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("single user = %d", res.StatusCode)
	}

	// Setting a password starts a session for the current browser.
	res, _ = authJSON(t, fresh, http.MethodPost, stack.server.URL+"/account/password",
		`{"new_password":"password123"}`)
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("set password = %d", res.StatusCode)
	}
	// A new browser now needs the password.
	locked := newJarClient(t)
	res, _ = authJSON(t, locked, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("passworded single user = %d, want 401", res.StatusCode)
	}
	res, _ = authJSON(t, locked, http.MethodPost, stack.server.URL+"/auth/login",
		`{"username":"local","password":"password123"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("passworded login = %d", res.StatusCode)
	}

	// Removing it restores autologin.
	res, _ = authJSON(t, locked, http.MethodPost, stack.server.URL+"/account/password",
		`{"current_password":"password123","new_password":""}`)
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("remove password = %d", res.StatusCode)
	}
	again := newJarClient(t)
	res, _ = authJSON(t, again, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("autologin after removal = %d", res.StatusCode)
	}
}

func TestSetupLoopbackOnly(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	req := httptest.NewRequest(http.MethodPost, "/auth/setup",
		strings.NewReader(`{"username":"x","password":"password123","mode":"single"}`))
	req.Header.Set("Content-Type", "application/json")
	req.RemoteAddr = "192.0.2.10:1234"
	rec := httptest.NewRecorder()
	stack.server.Config.Handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", rec.Code)
	}
}

func TestLastAdminAndAccountDeletion(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	admin1 := newJarClient(t)
	res, _ := authJSON(t, admin1, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"one","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	res, _ = authJSON(t, admin1, http.MethodPost, stack.server.URL+"/users",
		`{"username":"two","password":"password123","role":"admin"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create admin2 = %d", res.StatusCode)
	}
	res, _ = authJSON(t, admin1, http.MethodPost, stack.server.URL+"/users",
		`{"username":"bob","password":"password123","role":"user"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create bob = %d", res.StatusCode)
	}
	admin2 := newJarClient(t)
	res, _ = authJSON(t, admin2, http.MethodPost, stack.server.URL+"/auth/login",
		`{"username":"two","password":"password123"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("admin2 login = %d", res.StatusCode)
	}
	// Two admins exist, so user 1 can be demoted.
	res, _ = authJSON(t, admin2, http.MethodPatch, stack.server.URL+"/users/1", `{"role":"user"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("demote user1 = %d", res.StatusCode)
	}
	// User 2 is now the last admin and cannot be demoted.
	res, _ = authJSON(t, admin2, http.MethodPatch, stack.server.URL+"/users/2", `{"role":"user"}`)
	if res.StatusCode != http.StatusConflict {
		t.Fatalf("demote last admin = %d, want 409", res.StatusCode)
	}
	// Profile data is removed with the account.
	dir := stack.spaces.UserDir(3)
	if _, err := os.Stat(dir); err != nil {
		t.Fatalf("bob data dir missing: %v", err)
	}
	res, _ = authJSON(t, admin2, http.MethodDelete, stack.server.URL+"/users/3", "")
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete bob = %d", res.StatusCode)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("bob data dir survived delete: %v", err)
	}
	// User 1 has no permanent protection once another admin exists.
	dir1 := stack.spaces.UserDir(1)
	res, _ = authJSON(t, admin2, http.MethodDelete, stack.server.URL+"/users/1", "")
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete user1 = %d", res.StatusCode)
	}
	if _, err := os.Stat(dir1); !os.IsNotExist(err) {
		t.Fatalf("user1 data dir survived delete: %v", err)
	}
}

func TestAccountSessions(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	first := newJarClient(t)
	res, _ := authJSON(t, first, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"one","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	second := newJarClient(t)
	res, _ = authJSON(t, second, http.MethodPost, stack.server.URL+"/auth/login",
		`{"username":"one","password":"password123"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("second login = %d", res.StatusCode)
	}
	_, body := authJSON(t, first, http.MethodGet, stack.server.URL+"/account/sessions", "")
	sessions, _ := body["sessions"].([]any)
	if len(sessions) != 2 {
		t.Fatalf("sessions = %d, want 2", len(sessions))
	}
	var other string
	for _, raw := range sessions {
		s := raw.(map[string]any)
		if s["current"] != true {
			other, _ = s["id"].(string)
		}
	}
	if other == "" {
		t.Fatal("no non-current session")
	}
	res, _ = authJSON(t, first, http.MethodDelete, stack.server.URL+"/account/sessions/"+other, "")
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke session = %d", res.StatusCode)
	}
	res, _ = authJSON(t, second, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked session request = %d, want 401", res.StatusCode)
	}
}

func TestInviteFlow(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	admin := newJarClient(t)
	res, _ := authJSON(t, admin, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"one","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	res, body := authJSON(t, admin, http.MethodPost, stack.server.URL+"/users/invite",
		`{"username":"invitee","role":"user"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create invite = %d", res.StatusCode)
	}
	invite, _ := body["invite"].(map[string]any)
	token, _ := invite["token"].(string)
	if token == "" {
		t.Fatalf("invite body = %+v", body)
	}

	invitee := newJarClient(t)
	res, info := authJSON(t, invitee, http.MethodGet, stack.server.URL+"/auth/invite?token="+token, "")
	if res.StatusCode != http.StatusOK || info["username"] != "invitee" {
		t.Fatalf("validate invite = %d %+v", res.StatusCode, info)
	}
	res, _ = authJSON(t, invitee, http.MethodPost, stack.server.URL+"/auth/login",
		`{"username":"invitee","password":"password123"}`)
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("pending login = %d, want 401", res.StatusCode)
	}
	res, _ = authJSON(t, invitee, http.MethodPost, stack.server.URL+"/auth/accept-invite",
		`{"token":"`+token+`","password":"password123"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("accept invite = %d", res.StatusCode)
	}
	res, _ = authJSON(t, invitee, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("invitee session = %d", res.StatusCode)
	}
	res, _ = authJSON(t, newJarClient(t), http.MethodPost, stack.server.URL+"/auth/accept-invite",
		`{"token":"`+token+`","password":"password123"}`)
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("reused invite = %d, want 404", res.StatusCode)
	}
}

// TestAppPathMethodMismatchIsJSON405 pins B-44: a GET on a write-only app
// path returns a JSON 405 with Allow, not the static file server's 404.
func TestAppPathMethodMismatchIsJSON405(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	res, body := authJSON(t, newJarClient(t), http.MethodGet, stack.server.URL+"/import", "")
	if res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want 405", res.StatusCode)
	}
	if allow := res.Header.Get("Allow"); !strings.Contains(allow, http.MethodPost) {
		t.Fatalf("Allow = %q", allow)
	}
	if body["code"] != "method_not_allowed" {
		t.Fatalf("body = %v", body)
	}
}
