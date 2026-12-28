package httpapi_test

import (
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
)

// Every administrator route refuses a normal account and a signed-out caller in
// the server itself, whatever the UI shows, and every /admin/ route is one.
func TestAdminRoutesRefuseEveryoneElse(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	admin, bob := newJarClient(t), newJarClient(t)
	h.setupAdmin(t, admin)
	h.jsonReq(t, admin, http.MethodPost, "/admin/accounts",
		map[string]any{"username": "bob", "password": "password123"}).expect(t, http.StatusOK)
	h.login(t, bob, "bob", "password123")

	reg := httpapi.NewRegistry()
	httpapi.RegisterRoutes(reg, httpapi.Deps{})
	fill := strings.NewReplacer("{id}", "x", "{name}", "x", "{action}", "stop")
	checked := 0
	for _, rt := range reg.Routes() {
		if strings.HasPrefix(rt.Path, "/admin/") != (rt.Access == httpapi.AccessAdmin) {
			t.Errorf("%s %s has access %q", rt.Method, rt.Path, rt.Access)
		}
		if rt.Access != httpapi.AccessAdmin {
			continue
		}
		checked++
		path := fill.Replace(rt.Path)
		if got := h.jsonReq(t, bob, rt.Method, path, map[string]any{}).Status; got != http.StatusForbidden {
			t.Errorf("%s %s as a normal user = %d, want 403", rt.Method, path, got)
		}
		if got := h.jsonReq(t, newJarClient(t), rt.Method, path, map[string]any{}).Status; got != http.StatusUnauthorized {
			t.Errorf("%s %s signed out = %d, want 401", rt.Method, path, got)
		}
	}
	if checked < 20 {
		t.Fatalf("only %d administrator routes checked", checked)
	}
}
