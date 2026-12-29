package httpapi_test

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"chronicles-decree/server/internal/config"
)

type serverSetupBody struct {
	Listen         string `json:"listen"`
	DataDir        string `json:"data_dir"`
	Remote         bool   `json:"remote"`
	MeaningAllowed bool   `json:"meaning_allowed"`
	CompanionUsed  bool   `json:"companion_used"`
}

func readServerSetup(t *testing.T, h *testHarness, client *http.Client) *serverSetupBody {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/auth/status", nil)
	resp.expect(t, http.StatusOK)
	var status struct {
		Server *serverSetupBody `json:"server"`
	}
	resp.decode(t, &status)
	return status.Server
}

func TestFirstSetupTakesServerSettings(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	before := readServerSetup(t, h, client)
	if before == nil || before.Listen != "127.0.0.1:8080" || before.Remote {
		t.Fatalf("server = %+v", before)
	}
	moves := 0
	h.sys.SetRelisten(func(context.Context) error { moves++; return nil })
	network := map[string]any{"server.listen": "0.0.0.0:8080", "vectors.allowed": true, "companion.enabled": false}

	// Other devices sign in with a password, so opening needs one. A refusal
	// saves nothing.
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": "admin", "settings": network})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": "admin", "password": "short", "settings": network})
	resp.expect(t, http.StatusBadRequest)
	if now := readServerSetup(t, h, client); now.Listen != before.Listen || now.MeaningAllowed || moves != 0 {
		t.Fatalf("a refused setup changed the server: %+v, moves %d", now, moves)
	}

	resp = h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{"username": "admin", "password": "long enough", "settings": network})
	resp.expect(t, http.StatusOK)
	if moves != 1 {
		t.Fatalf("moves = %d", moves)
	}
	// With an account the status says nothing about the server any more.
	if left := readServerSetup(t, h, client); left != nil {
		t.Fatalf("server after setup = %+v", left)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/admin/server-setup", nil)
	resp.expect(t, http.StatusOK)
	var now serverSetupBody
	resp.decode(t, &now)
	if now.Listen != "0.0.0.0:8080" || !now.MeaningAllowed || now.CompanionUsed || now.DataDir == "" {
		t.Fatalf("server = %+v", now)
	}
	// The switch holds at once, and compression says who can change it.
	resp = h.jsonReq(t, client, http.MethodGet, "/profile/effective", nil)
	resp.expect(t, http.StatusOK)
	if block := resp.mapBody(t)["server_compression_block"]; block != "off" {
		t.Fatalf("block = %v", block)
	}
	resp = h.jsonReq(t, newJarClient(t), http.MethodGet, "/admin/server-setup", nil)
	resp.expect(t, http.StatusUnauthorized)
}

func TestFirstSetupKeepsTheAddressThatWorks(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.sys.SetRelisten(func(context.Context) error { return errors.New("in use") })
	resp := h.jsonReq(t, client, http.MethodPost, "/auth/setup", map[string]any{
		"username": "admin", "password": "long enough", "settings": map[string]any{"server.listen": "0.0.0.0:1"},
	})
	resp.expect(t, http.StatusConflict)
	values, err := h.sysCfg.GetAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if listen, ok := config.GetPath(values, "server.listen"); ok {
		t.Fatalf("the address that failed is saved: %v", listen)
	}
	// Nothing is lost: the setup goes on.
	h.setupAdmin(t, client)
}
