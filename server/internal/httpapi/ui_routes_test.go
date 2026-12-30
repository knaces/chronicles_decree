package httpapi_test

import (
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

func (h *testHarness) uis(t *testing.T, client *http.Client) httpapi.UIsResponse {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/uis", nil)
	resp.expect(t, http.StatusOK)
	var out httpapi.UIsResponse
	resp.decode(t, &out)
	return out
}

// opens is where the browser of client ends up when it opens path.
func (h *testHarness) opens(t *testing.T, client *http.Client, path string) string {
	t.Helper()
	once := &http.Client{Jar: client.Jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp := h.jsonReq(t, once, http.MethodGet, path, nil, map[string]string{"Accept": "text/html"})
	if resp.Status == http.StatusOK {
		return path
	}
	resp.expect(t, http.StatusFound)
	if cache := resp.Header.Get("Cache-Control"); cache != "no-store" {
		t.Fatalf("redirect Cache-Control = %q", cache)
	}
	target := resp.Header.Get("Location")
	// The target serves a page: a redirect never leads to another.
	h.jsonReq(t, once, http.MethodGet, target, nil, map[string]string{"Accept": "text/html"}).expect(t, http.StatusOK)
	return target
}

func (h *testHarness) expectOpens(t *testing.T, client *http.Client, path, want string) {
	t.Helper()
	if got := h.opens(t, client, path); got != want {
		t.Fatalf("%s opens %s, want %s", path, got, want)
	}
}

func (h *testHarness) chooseUI(t *testing.T, client *http.Client, ui string, status int) {
	t.Helper()
	h.jsonReq(t, client, http.MethodPut, "/account/ui", map[string]any{"ui": ui}).expect(t, status)
}

func TestOnlyAccountChoosesTheUIForTheLoginPageToo(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin, nobody := newJarClient(t), newRawClient()
	h.expectOpens(t, nobody, "/", "/default/?landing=1")
	h.setupAdmin(t, admin)

	h.expectOpens(t, admin, "/", "/default/")
	h.chooseUI(t, admin, "gone", http.StatusBadRequest)
	h.chooseUI(t, admin, "admin", http.StatusBadRequest) // the server answers at /admin itself
	h.chooseUI(t, admin, "alt", http.StatusOK)

	h.expectOpens(t, admin, "/", "/alt/")
	h.expectOpens(t, admin, "/chat/c1?turn=2&x=a%2Fb", "/alt/chat/c1?turn=2&x=a%2Fb")
	h.expectOpens(t, admin, "//example.org/x", "/alt//example.org/x")
	h.expectOpens(t, nobody, "/chat/c1?turn=2", "/alt/chat/c1?turn=2&landing=1")
	// The shipped one is always there at its own address.
	h.expectOpens(t, admin, "/default/settings", "/default/settings")

	got := h.uis(t, admin)
	if !got.OnlyAccount || got.Chosen != "alt" || got.Landing != "alt" || got.Start != "alt" || got.StartFixed {
		t.Fatalf("uis = %+v", got)
	}

	// Its folder is gone: the shipped one opens, and the choice is kept.
	if err := os.Rename(filepath.Join(h.themesDir, "alt"), filepath.Join(h.themesDir, ".alt")); err != nil {
		t.Fatal(err)
	}
	h.expectOpens(t, admin, "/", "/default/")
	h.expectOpens(t, nobody, "/", "/default/?landing=1")
	if got := h.uis(t, admin); got.Chosen != "alt" || got.Landing != "default" || got.Start != "default" {
		t.Fatalf("uis without the folder = %+v", got)
	}
}

func TestAccountsStartWithTheAdminsUIAndChooseTheirOwn(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin, bob := newJarClient(t), newJarClient(t)
	h.setupAdmin(t, admin)
	h.chooseUI(t, admin, "alt", http.StatusOK)
	h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{"username": "bob", "password": "password123"}).expect(t, http.StatusOK)
	h.login(t, bob, "bob", "password123")
	h.expectOpens(t, bob, "/", "/alt/")

	// With several accounts a choice is only one's own.
	h.chooseUI(t, admin, "default", http.StatusOK)
	h.expectOpens(t, admin, "/", "/default/")
	h.expectOpens(t, newRawClient(), "/", "/alt/?landing=1")

	setting := func(patch map[string]any, status int) {
		t.Helper()
		var config struct {
			Revision int64 `json:"revision"`
		}
		h.jsonReq(t, admin, http.MethodGet, "/admin/system-config", nil).decode(t, &config)
		h.jsonReq(t, admin, http.MethodPatch, "/admin/system-config",
			map[string]any{"expected_revision": config.Revision, "patch": patch}).expect(t, status)
	}
	// A new start is not taken over by accounts that exist.
	setting(map[string]any{"ui": map[string]any{"start": "default"}}, http.StatusOK)
	h.expectOpens(t, bob, "/", "/alt/")
	h.expectOpens(t, newRawClient(), "/", "/default/?landing=1")

	setting(map[string]any{"ui": map[string]any{"hidden": []string{"alt"}}}, http.StatusOK)
	h.expectOpens(t, bob, "/", "/default/")
	h.chooseUI(t, bob, "alt", http.StatusBadRequest)
	if got := h.uis(t, bob); !reflect.DeepEqual(got.UIs, []httpapi.UIInfo{{ID: "default", Shipped: true}}) || got.Chosen != "alt" || got.Landing != "default" {
		t.Fatalf("uis of bob = %+v", got)
	}
	want := []httpapi.UIInfo{{ID: "admin", Problem: "name"}, {ID: "alt", Hidden: true}, {ID: "default", Shipped: true}}
	if got := h.uis(t, admin); !reflect.DeepEqual(got.UIs, want) || got.OnlyAccount {
		t.Fatalf("uis of the admin = %+v", got)
	}
}

func TestUISettingsKeepTheStartAvailable(t *testing.T) {
	bad := map[string]any{"ui": map[string]any{"start": "alt", "hidden": []any{"alt"}}}
	if err := httpapi.ValidateUISettings(bad); err == nil {
		t.Fatal("hiding the start was accepted")
	}
	good := map[string]any{"ui": map[string]any{"start": "alt", "hidden": []any{"other"}}}
	if err := httpapi.ValidateUISettings(good); err != nil {
		t.Fatal(err)
	}
}
