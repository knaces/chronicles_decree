package httpapi_test

import (
	"net/http"
	"net/url"
	"testing"
)

func cookieValue(t *testing.T, cookies []*http.Cookie, name string) string {
	t.Helper()
	for _, c := range cookies {
		if c.Name == name {
			return c.Value
		}
	}
	t.Fatalf("cookie %q missing from %v", name, cookies)
	return ""
}

func setOnlyCookies(t *testing.T, client *http.Client, serverURL string, cookies ...*http.Cookie) {
	t.Helper()
	parsed, err := url.Parse(serverURL)
	if err != nil {
		t.Fatalf("parse url: %v", err)
	}
	client.Jar.SetCookies(parsed, cookies)
}

// TestRefreshCookieFlow covers transparent refresh (access cookie gone) and
// the explicit rotation endpoint.
func TestRefreshCookieFlow(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	admin := newJarClient(t)
	res, _ := authJSON(t, admin, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"one","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	refresh := cookieValue(t, res.Cookies(), "chronicles_refresh")
	device := cookieValue(t, res.Cookies(), "chronicles_device")

	// A client with only the refresh cookie gets an access cookie minted.
	refresher := newJarClient(t)
	setOnlyCookies(t, refresher, stack.server.URL,
		&http.Cookie{Name: "chronicles_refresh", Value: refresh, Path: "/"},
		&http.Cookie{Name: "chronicles_device", Value: device, Path: "/"})
	res, _ = authJSON(t, refresher, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("refresh-backed request = %d", res.StatusCode)
	}
	if cookieValue(t, res.Cookies(), "chronicles_session") == "" {
		t.Fatal("transparent refresh set no access cookie")
	}

	// Explicit rotation keeps both cookies live.
	res, _ = authJSON(t, refresher, http.MethodPost, stack.server.URL+"/auth/refresh", "")
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("refresh = %d", res.StatusCode)
	}
	if cookieValue(t, res.Cookies(), "chronicles_refresh") == "" {
		t.Fatal("rotation issued no refresh cookie")
	}

	// A tampered refresh token is rejected and clears the cookies.
	bad := newJarClient(t)
	setOnlyCookies(t, bad, stack.server.URL,
		&http.Cookie{Name: "chronicles_refresh", Value: "v1.bogus.bogus", Path: "/"},
		&http.Cookie{Name: "chronicles_device", Value: device, Path: "/"})
	res, _ = authJSON(t, bad, http.MethodPost, stack.server.URL+"/auth/refresh", "")
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("tampered refresh = %d, want 401", res.StatusCode)
	}
}

// TestStepUpReadOnly pins the risk gate: an unsafe request from a changed
// device is rejected with step_up_required, reads still work, and the password
// clears it.
func TestStepUpReadOnly(t *testing.T) {
	t.Parallel()
	stack := newAuthStack(t)
	client := newJarClient(t)
	res, _ := authJSON(t, client, http.MethodPost, stack.server.URL+"/auth/setup",
		`{"username":"one","password":"password123","mode":"multi"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("setup = %d", res.StatusCode)
	}
	access := cookieValue(t, res.Cookies(), "chronicles_session")
	refresh := cookieValue(t, res.Cookies(), "chronicles_refresh")

	// Same session cookies, different device token: a risk verdict.
	setOnlyCookies(t, client, stack.server.URL,
		&http.Cookie{Name: "chronicles_session", Value: access, Path: "/"},
		&http.Cookie{Name: "chronicles_refresh", Value: refresh, Path: "/"},
		&http.Cookie{Name: "chronicles_device", Value: "other-device", Path: "/"})

	res, _ = authJSON(t, client, http.MethodGet, stack.server.URL+"/user", "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("read after device change = %d, want 200", res.StatusCode)
	}
	res, body := authJSON(t, client, http.MethodPatch, stack.server.URL+"/user",
		`{"name":"Renamed"}`)
	if res.StatusCode != http.StatusForbidden || body["code"] != "step_up_required" {
		t.Fatalf("write after device change = %d %v", res.StatusCode, body)
	}
	res, _ = authJSON(t, client, http.MethodPost, stack.server.URL+"/auth/step-up",
		`{"password":"password123"}`)
	if res.StatusCode != http.StatusNoContent {
		t.Fatalf("step-up = %d", res.StatusCode)
	}
	res, _ = authJSON(t, client, http.MethodPatch, stack.server.URL+"/user",
		`{"name":"Renamed"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("write after step-up = %d", res.StatusCode)
	}
}
