package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The provider's own error text reaches the sole user and shared-install
// admins, never other accounts, and never carries the configured key.
func TestProviderErrorTextVisibility(t *testing.T) {
	const key = "configured-key-value"
	const reason = "no such model"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"message":"`+reason+` for `+key+`"}}`)
	}))
	t.Cleanup(upstream.Close)

	h := newHarness(t, harnessOptions{})
	createAPI := func(client *http.Client) string {
		h.jsonReq(t, client, http.MethodPut, "/secrets/k", map[string]any{"value": key, "account": "a"}).expect(t, http.StatusOK)
		resp := h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
			"name": "p", "protocol": "openai", "base_url": upstream.URL + "/v1", "endpoint_mode": "api",
			"auth_mode": "bearer", "secret_name": "k", "max_concurrency": 1,
		}).expect(t, http.StatusOK)
		var out struct {
			API struct {
				ID string `json:"id"`
			} `json:"api"`
		}
		resp.decode(t, &out)
		return out.API.ID
	}
	check := func(who string, client *http.Client, id string, visible bool) {
		t.Helper()
		models := h.jsonReq(t, client, http.MethodGet, "/apis/"+id+"/models", nil).expect(t, http.StatusBadGateway)
		probe := h.jsonReq(t, client, http.MethodPost, "/apis/"+id+"/test", nil).expect(t, http.StatusOK)
		for _, resp := range []*apiResponse{models, probe} {
			body := string(resp.Body)
			if strings.Contains(body, reason) != visible {
				t.Errorf("%s: visible = %v, body = %s", who, !visible, body)
			}
			if !strings.Contains(body, "Bad Request") || strings.Contains(body, key) {
				t.Errorf("%s: body = %s", who, body)
			}
		}
	}

	admin := newJarClient(t)
	setupPasswordless(t, h, admin, "local")
	adminAPI := createAPI(admin)
	check("single user", admin, adminAPI, true)

	h.jsonReq(t, admin, http.MethodPost, "/admin/accounts", map[string]any{
		"username": "bob", "password": "bobpass123", "actor_password": "localpass1",
	}).expect(t, http.StatusOK)
	check("shared admin", admin, adminAPI, true)

	bob := newJarClient(t)
	h.login(t, bob, "bob", "bobpass123")
	check("shared user", bob, createAPI(bob), false)
}
