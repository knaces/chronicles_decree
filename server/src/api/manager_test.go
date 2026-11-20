package api_test

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// newManager boots a storage manager (temp dir) wrapped in an
// api.Manager.
func newManager(t *testing.T) *api.Manager {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})
	return api.New(store)
}

func newTestAPI(t *testing.T, m *api.Manager) api.API {
	t.Helper()
	a, err := m.CreateAPI(context.Background(), api.API{
		Connection: "https://api.openai.com/v1",
		Protocol:   "openai",
		Config: &api.APIConfig{
			SecretName: "openai-key",
			Headers:    map[string]string{"X-Org": "acme"},
		},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	return a
}

// TestAPICRUD walks api rows through create/get/update/delete, including
// validation rejections and the not-found path.
func TestAPICRUD(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	// Validation: missing/unknown provider key.
	if _, err := m.CreateAPI(ctx, api.API{Connection: "y"}); err == nil {
		t.Error("CreateAPI without protocol should fail")
	}
	if _, err := m.CreateAPI(ctx, api.API{Protocol: "unknown", Connection: "y"}); err == nil {
		t.Error("CreateAPI with unknown provider should fail")
	}

	// Create -> Get round-trip.
	created := newTestAPI(t, m)
	got, err := m.GetAPI(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetAPI: %v", err)
	}
	if got.Config == nil || got.Config.SecretName != "openai-key" {
		t.Fatalf("config round-trip failed: %+v", got.Config)
	}
	if got.Config.Headers["X-Org"] != "acme" {
		t.Fatalf("headers round-trip failed: %+v", got.Config.Headers)
	}

	// Update: non-empty overwrites, nil leaves alone.
	updated, err := m.UpdateAPI(ctx, created.ID, api.API{
		Connection: "https://api.anthropic.com/v1",
	})
	if err != nil {
		t.Fatalf("UpdateAPI: %v", err)
	}
	if updated.Connection != "https://api.anthropic.com/v1" {
		t.Fatalf("connection update failed: %s", updated.Connection)
	}
	if updated.Protocol != "openai" {
		t.Fatalf("update clobbered untouched fields: %+v", updated)
	}
	if updated.Config == nil || updated.Config.SecretName != "openai-key" {
		t.Fatalf("update clobbered config: %+v", updated.Config)
	}

	// List returns every provider account (no type dimension).
	listed, err := m.ListAPIs(ctx)
	if err != nil {
		t.Fatalf("ListAPIs: %v", err)
	}
	if len(listed) != 1 {
		t.Fatalf("ListAPIs = %d rows, want 1", len(listed))
	}

	// Not-found on missing id.
	if _, err := m.GetAPI(ctx, 9999); !errors.Is(err, api.ErrNotFound) {
		t.Fatalf("GetAPI(9999) err = %v, want ErrNotFound", err)
	}

	// Delete works; double delete is not-found.
	if err := m.DeleteAPI(ctx, created.ID); err != nil {
		t.Fatalf("DeleteAPI: %v", err)
	}
	if err := m.DeleteAPI(ctx, created.ID); !errors.Is(err, api.ErrNotFound) {
		t.Fatalf("double delete err = %v, want ErrNotFound", err)
	}
}

// TestAPIDeleteBlockedByConnections verifies the ErrInUse guardrail:
// an api with downstream connections cannot be deleted.
func TestAPIDeleteBlockedByConnections(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	a := newTestAPI(t, m)
	if _, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "gpt-4o", APIID: a.ID,
		Config: &api.ConnectionConfig{Model: "gpt-4o"},
	}); err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	if err := m.DeleteAPI(ctx, a.ID); !errors.Is(err, api.ErrInUse) {
		t.Fatalf("DeleteAPI with refs err = %v, want ErrInUse", err)
	}
}

// TestConnectionCRUD walks downstream connection rows through
// create/get/update/delete. Type is a connection setting: one provider
// account can back chat and image connections, limited only by what the
// protocol supports.
func TestConnectionCRUD(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	account := newTestAPI(t, m)
	kobold, err := m.CreateAPI(ctx, api.API{
		Protocol: api.ProviderKoboldCpp,
		Config:   &api.APIConfig{Endpoint: api.EndpointConfig{Mode: "fixed", Host: "127.0.0.1", Port: 5001}},
	})
	if err != nil {
		t.Fatalf("CreateAPI kobold: %v", err)
	}

	// The protocol must support the connection type.
	if _, err := m.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "dall-e", APIID: kobold.ID,
	}); err == nil {
		t.Fatal("koboldcpp image connection should fail")
	}
	// Parent must exist.
	if _, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "x", APIID: 9999,
	}); err == nil {
		t.Fatal("CreateConnection with missing parent should fail")
	}

	// The same account backs a chat connection and an image connection.
	created, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "gpt-4o", Provider: "openrouter", APIID: account.ID,
		Config: &api.ConnectionConfig{
			Model:  "gpt-4o",
			Params: map[string]any{"temperature": 0.7},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	imageConn, err := m.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "dall-e", APIID: account.ID,
		Config: &api.ConnectionConfig{Model: "gpt-image-1"},
	})
	if err != nil {
		t.Fatalf("image connection on the same account: %v", err)
	}
	// An omitted type defaults to chat when the protocol supports it.
	implicit, err := m.CreateConnection(ctx, api.Connection{
		Name: "implicit", APIID: account.ID, Config: &api.ConnectionConfig{Model: "m"},
	})
	if err != nil || implicit.Type != "chat" {
		t.Fatalf("implicit type = %+v, %v", implicit, err)
	}
	got, err := m.GetConnection(ctx, created.ID)
	if err != nil {
		t.Fatalf("GetConnection: %v", err)
	}
	if got.Config == nil || got.Config.Model != "gpt-4o" || got.Provider != "openrouter" {
		t.Fatalf("config round-trip failed: %+v", got)
	}

	// Update: change name and model; keep type/parent.
	updated, err := m.UpdateConnection(ctx, created.ID, api.Connection{
		Name: "gpt-4o-mini",
		Config: &api.ConnectionConfig{
			Model:  "gpt-4o-mini",
			Params: map[string]any{"temperature": 0.5},
		},
	})
	if err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	if updated.Name != "gpt-4o-mini" || updated.Config.Model != "gpt-4o-mini" {
		t.Fatalf("update failed: %+v", updated)
	}
	if updated.APIID != account.ID || updated.Type != "chat" {
		t.Fatalf("update clobbered parent/type: %+v", updated)
	}

	// Moving to an account whose protocol cannot serve the type fails.
	if _, err := m.UpdateConnection(ctx, imageConn.ID, api.Connection{
		APIID: kobold.ID,
	}); err == nil {
		t.Fatal("UpdateConnection of an image connection to a kobold parent should fail")
	}

	// List by type filter.
	chatConns, err := m.ListConnections(ctx, "chat")
	if err != nil {
		t.Fatalf("ListConnections: %v", err)
	}
	if len(chatConns) != 2 {
		t.Fatalf("ListConnections(chat) = %d, want 2", len(chatConns))
	}

	// Delete connections, then api becomes deletable.
	if err := m.DeleteAPI(ctx, account.ID); !errors.Is(err, api.ErrInUse) {
		t.Fatalf("DeleteAPI with connections still attached = %v, want ErrInUse", err)
	}
	for _, connID := range []int64{created.ID, implicit.ID, imageConn.ID} {
		if err := m.DeleteConnection(ctx, connID); err != nil {
			t.Fatalf("DeleteConnection: %v", err)
		}
	}
	if err := m.DeleteAPI(ctx, account.ID); err != nil {
		t.Fatalf("DeleteAPI after ref removal: %v", err)
	}
}

// TestResolveConnection pins the inheritance contract: base URL always
// from the api row, model from connection config, merged headers
// (connection-level wins per key), and secret name from the api config.
func TestResolveConnection(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()

	a := newTestAPI(t, m)

	conn, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "chat-default", APIID: a.ID,
		Config: &api.ConnectionConfig{
			Model:       "gpt-4o",
			ExtraHeader: map[string]string{"X-Route": "chat"},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	rc, err := m.ResolveConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	if rc.Connection != "https://api.openai.com/v1" {
		t.Fatalf("base URL = %q, want api base", rc.Connection)
	}
	if rc.Model != "gpt-4o" {
		t.Fatalf("model = %q, want gpt-4o", rc.Model)
	}
	if rc.Headers["X-Org"] != "acme" || rc.Headers["X-Route"] != "chat" {
		t.Fatalf("merged headers wrong: %v", rc.Headers)
	}
	if rc.SecretName != "openai-key" {
		t.Fatalf("secret name = %q, want openai-key", rc.SecretName)
	}

	// Per-key header override wins; base URL still comes from the api.
	conn2, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "header-override", APIID: a.ID,
		Config: &api.ConnectionConfig{
			ExtraHeader: map[string]string{"X-Org": "override-org"},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection override: %v", err)
	}
	rc2, err := m.ResolveConnection(ctx, conn2.ID)
	if err != nil {
		t.Fatalf("ResolveConnection override: %v", err)
	}
	if rc2.Connection != "https://api.openai.com/v1" {
		t.Fatalf("base URL = %q, want api base", rc2.Connection)
	}
	if rc2.Headers["X-Org"] != "override-org" {
		t.Fatalf("per-key header override failed: %v", rc2.Headers)
	}
	if rc2.SecretName != "openai-key" {
		t.Fatalf("secret name should inherit: %q", rc2.SecretName)
	}

	// API-level resolution carries no connection choices.
	ra, err := m.ResolveAPI(ctx, a.ID)
	if err != nil {
		t.Fatalf("ResolveAPI: %v", err)
	}
	if ra.Connection != "https://api.openai.com/v1" || ra.Model != "" || ra.SecretName != "openai-key" {
		t.Fatalf("ResolveAPI = %+v", ra)
	}

	// Not-found path.
	if _, err := m.ResolveConnection(ctx, 9999); !errors.Is(err, api.ErrNotFound) {
		t.Fatalf("ResolveConnection(9999) err = %v, want ErrNotFound", err)
	}
}
