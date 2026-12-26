package httpapi_test

import (
	"net/http"
	"testing"
)

// TestEndingSessions covers the three ways a session is ended from the UI.
func TestEndingSessions(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	first, second := newJarClient(t), newJarClient(t)
	h.setupAdmin(t, first)
	h.login(t, second, "admin", "password123")

	var sessions struct {
		CurrentFamilyID string `json:"current_family_id"`
	}
	resp := h.jsonReq(t, second, http.MethodGet, "/account/sessions", nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &sessions)
	h.jsonReq(t, first, http.MethodDelete, "/account/sessions/"+sessions.CurrentFamilyID, nil).expect(t, http.StatusOK)
	h.jsonReq(t, second, http.MethodGet, "/account", nil).expect(t, http.StatusUnauthorized)
	h.jsonReq(t, first, http.MethodGet, "/account", nil).expect(t, http.StatusOK)

	h.login(t, second, "admin", "password123")
	var kicked struct {
		Revoked int64 `json:"revoked"`
	}
	resp = h.jsonReq(t, first, http.MethodPost, "/admin/sessions/kick-all", map[string]any{})
	resp.expect(t, http.StatusOK)
	resp.decode(t, &kicked)
	if kicked.Revoked != 2 {
		t.Fatalf("kicked %d sessions, want 2", kicked.Revoked)
	}
	for _, client := range []*http.Client{first, second} {
		h.jsonReq(t, client, http.MethodGet, "/account", nil).expect(t, http.StatusUnauthorized)
	}

	h.login(t, first, "admin", "password123")
	h.jsonReq(t, first, http.MethodPost, "/admin/keys/rotate", map[string]any{}).expect(t, http.StatusOK)
	h.jsonReq(t, first, http.MethodGet, "/account", nil).expect(t, http.StatusUnauthorized)
	h.login(t, first, "admin", "password123")
	h.jsonReq(t, first, http.MethodGet, "/account", nil).expect(t, http.StatusOK)
}
