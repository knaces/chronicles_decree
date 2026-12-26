package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
)

func TestHomeAccessNeedsAPasswordAndHidesTheToken(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	const path, token = "/admin/home-access", "a-token-nobody-may-read"
	get := func() string {
		t.Helper()
		res := h.jsonReq(t, client, http.MethodGet, path, nil)
		res.expect(t, http.StatusOK)
		return string(res.Body)
	}
	if body := get(); !strings.Contains(body, `"state":"off"`) || !strings.Contains(body, `"port":443`) {
		t.Fatalf("fresh install: %s", body)
	}
	refused := func(path string, change map[string]any, want string) {
		t.Helper()
		res := h.jsonReq(t, client, http.MethodPut, path, change)
		if res.Status != http.StatusBadRequest || !strings.Contains(string(res.Body), want) || strings.Contains(string(res.Body), token) {
			t.Fatalf("put %s = %d %s, want %q", path, res.Status, res.Body, want)
		}
	}
	on := map[string]any{"enabled": true, "provider": "duckdns", "name": "tale.example.com", "address_mode": "lan", "fixed_address": "", "port": 443, "token": token}
	refused(path, on, "ends in .duckdns.org")
	if body := get(); strings.Contains(body, token) || !strings.Contains(body, `"token_saved":false`) {
		t.Fatalf("after a refused change: %s", body)
	}

	h.jsonReq(t, client, http.MethodPost, "/account/password/clear", map[string]any{"current_password": "password123"}).expect(t, http.StatusOK)
	refused(path, on, "set a password")
	refused(path+"/tailscale", map[string]any{"on": true}, "set a password")
	if res := h.jsonReq(t, newJarClient(t), http.MethodGet, path, nil); res.Status != http.StatusUnauthorized {
		t.Fatalf("without a session = %d", res.Status)
	}
}
