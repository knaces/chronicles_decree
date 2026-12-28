package httpapi_test

import (
	"net/http"
	"testing"
	"time"

	"chronicles-decree/server/internal/httpapi"
)

func TestIdleLogoutRoutes(t *testing.T) {
	clk := &testClock{now: time.Now()}
	h := newHarness(t, harnessOptions{clock: clk.Now})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	h.jsonReq(t, client, http.MethodPut, "/account/idle-logout", map[string]any{"minutes": 2}).expect(t, http.StatusBadRequest)
	resp := h.jsonReq(t, client, http.MethodPut, "/account/idle-logout", map[string]any{"minutes": 15})
	resp.expect(t, http.StatusOK)
	var got httpapi.AccountResponse
	resp.decode(t, &got)
	if got.Account.IdleLogoutMinutes != 15 {
		t.Fatalf("account = %+v", got.Account)
	}

	clk.Advance(14 * time.Minute)
	h.jsonReq(t, client, http.MethodPost, "/account/activity", map[string]any{"idle_ms": 1000}).expect(t, http.StatusOK)
	clk.Advance(14 * time.Minute)
	h.jsonReq(t, client, http.MethodGet, "/account", nil).expect(t, http.StatusOK)
	clk.Advance(4 * time.Minute)
	h.jsonReq(t, client, http.MethodGet, "/account", nil).expect(t, http.StatusUnauthorized)
}
