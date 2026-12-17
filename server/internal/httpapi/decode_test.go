package httpapi_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestStrictDecodeErrors(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	// Unknown field -> 400 validation.
	resp := h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`{"username":"admin","password":"password123","extra":1}`),
		"application/json", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" || !strings.Contains(e.Detail, "unknown field") {
		t.Fatalf("unknown field error = %+v body=%s", e, string(resp.Body))
	}

	// Wrong Content-Type -> 415.
	resp = h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`{"username":"admin","password":"password123"}`),
		"text/plain", nil)
	resp.expect(t, http.StatusUnsupportedMediaType)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("415 code = %q", e.Code)
	}

	// application/json with charset parameter is accepted (auth still fails 401).
	resp = h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`{"username":"admin","password":"password123"}`),
		"application/json; charset=utf-8", nil)
	resp.expect(t, http.StatusUnauthorized)

	// Trailing data -> 400.
	resp = h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`{"username":"admin","password":"password123"} {"x":1}`),
		"application/json", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("trailing data code = %q", e.Code)
	}

	// Malformed JSON -> 400.
	resp = h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`{"username":`), "application/json", nil)
	resp.expect(t, http.StatusBadRequest)

	// Non-object top-level value -> 400.
	resp = h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`[]`), "application/json", nil)
	resp.expect(t, http.StatusBadRequest)

	// Empty body on a body-required route -> 400.
	resp = h.request(t, client, http.MethodPost, "/auth/login", nil, "", nil)
	resp.expect(t, http.StatusBadRequest)

	// No mutation happened: still no accounts.
	resp = h.request(t, client, http.MethodGet, "/auth/status", nil, "", nil)
	resp.expect(t, http.StatusOK)
	var status struct {
		HasAccounts bool `json:"has_accounts"`
	}
	resp.decode(t, &status)
	if status.HasAccounts {
		t.Fatal("decode failure mutated state")
	}
}

func TestStrictDecodeOversize(t *testing.T) {
	h := newHarness(t, harnessOptions{overrides: map[string]any{"http.max_body_bytes": 32}})
	client := newRawClient()

	// Within the configured 32-byte cap but wrong credentials -> 401 (decode passed).
	resp := h.request(t, client, http.MethodPost, "/auth/login",
		[]byte(`{"username":"a","password":"b"}`), "application/json", nil)
	resp.expect(t, http.StatusUnauthorized)

	// Over the cap -> 413.
	large := []byte(`{"username":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","password":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}`)
	resp = h.request(t, client, http.MethodPost, "/auth/login", large, "application/json", nil)
	resp.expect(t, http.StatusRequestEntityTooLarge)
	e := resp.errorBody(t)
	if e.Code != "validation" {
		t.Fatalf("413 code = %q", e.Code)
	}
	var limit int64
	if err := json.Unmarshal(e.Limit, &limit); err != nil || limit != 32 {
		t.Fatalf("413 limit = %s err=%v, want 32", string(e.Limit), err)
	}
}

func TestEmptyBodyOptionalRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newRawClient()

	// Logout with no body and no Content-Type succeeds and clears cookies.
	resp := h.request(t, client, http.MethodPost, "/auth/logout", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("logout body = %q, want {}", string(resp.Body))
	}
	setCookies := rawSetCookies(resp)
	for _, name := range []string{"cd_access", "cd_refresh", "cd_device"} {
		if !strings.Contains(setCookies, name+"=;") {
			t.Fatalf("logout did not clear %s: %s", name, setCookies)
		}
	}

	// Refresh with empty body reaches the handler and fails on missing cookie (401, not 400).
	resp = h.request(t, client, http.MethodPost, "/auth/refresh", nil, "", nil)
	resp.expect(t, http.StatusUnauthorized)

	// Empty JSON object body works on bodyless posts too.
	resp = h.request(t, client, http.MethodPost, "/auth/logout", []byte(`{}`), "application/json", nil)
	resp.expect(t, http.StatusOK)

	// Non-object on bodyless post is rejected: Empty is a struct type.
	resp = h.request(t, client, http.MethodPost, "/auth/logout", []byte(`null`), "application/json", nil)
	resp.expect(t, http.StatusBadRequest)
}
