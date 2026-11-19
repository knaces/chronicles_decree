package chat

import (
	"context"
	"errors"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

type stubSecrets struct {
	value string
	err   error
}

func (s stubSecrets) Get(context.Context, string) (string, error)     { return s.value, s.err }
func (s stubSecrets) Account(context.Context, string) (string, error) { return "account", nil }

// newConnFixture builds a manager with a real api manager over a temp store.
func newConnFixture(t *testing.T) (*Manager, *api.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	apis := api.New(store)
	m := New(store, nil, apis, nil)
	t.Cleanup(func() { m.Close(context.Background()) })
	return m, apis
}

type connFixture struct {
	chat, image, mmImage, mmNoImage, imageText, hidden int64
}

func createConns(t *testing.T, apis *api.Manager) connFixture {
	t.Helper()
	ctx := context.Background()
	mkAPI := func(kind string) int64 {
		a, err := apis.CreateAPI(ctx, api.API{
			Type: kind, Name: "api-" + kind, Connection: "http://provider.test/v1", Protocol: "openai",
		})
		if err != nil {
			t.Fatalf("CreateAPI %s: %v", kind, err)
		}
		return a.ID
	}
	mk := func(name, kind string, apiID int64, cfg *api.ConnectionConfig) int64 {
		conn, err := apis.CreateConnection(ctx, api.Connection{Type: kind, Name: name, APIID: apiID, Config: cfg})
		if err != nil {
			t.Fatalf("CreateConnection %s: %v", name, err)
		}
		return conn.ID
	}
	chatAPI, imageAPI := mkAPI("chat"), mkAPI("image")
	mmAPI, textAPI := mkAPI("multimodal"), mkAPI("image_textgen")
	out := connFixture{
		chat:      mk("chat", "chat", chatAPI, &api.ConnectionConfig{Model: "m"}),
		image:     mk("image", "image", imageAPI, &api.ConnectionConfig{Model: "img"}),
		mmImage:   mk("mm-image", "multimodal", mmAPI, &api.ConnectionConfig{Model: "mm", Multimodal: api.MultimodalCapabilities{Image: true}}),
		mmNoImage: mk("mm-text", "multimodal", mmAPI, &api.ConnectionConfig{Model: "mm"}),
		imageText: mk("textgen", "image_textgen", textAPI, &api.ConnectionConfig{Model: "tg"}),
	}
	// A connection row that no longer resolves (simulates a stale id).
	out.hidden = 9999
	return out
}

// TestValidateConnectionUses pins the one capability predicate table.
func TestValidateConnectionUses(t *testing.T) {
	t.Parallel()
	m, apis := newConnFixture(t)
	ctx := context.Background()
	conn := createConns(t, apis)

	ok := func(use connectionUse, id int64) {
		t.Helper()
		if err := m.validateConnection(ctx, id, use); err != nil {
			t.Errorf("%s %d: %v", use, id, err)
		}
	}
	bad := func(use connectionUse, id int64) {
		t.Helper()
		err := m.validateConnection(ctx, id, use)
		if err == nil {
			t.Errorf("%s %d: expected rejection", use, id)
			return
		}
		if !errors.Is(err, apperr.ErrNotConfigured) {
			t.Errorf("%s %d: err = %v, want not_configured", use, id, err)
		}
	}

	ok(useChat, conn.chat)
	ok(useChat, conn.mmImage)
	bad(useChat, conn.image)
	bad(useChat, conn.imageText)

	ok(useImage, conn.image)
	ok(useImage, conn.mmImage)
	bad(useImage, conn.mmNoImage)
	bad(useImage, conn.chat)

	ok(useImageText, conn.imageText)
	ok(useImageText, conn.chat)
	ok(useImageText, conn.mmImage)
	bad(useImageText, conn.image)

	bad(useChat, conn.hidden)
}

// TestResolveConnectionFetchesSecret pins the shared secret tail and its
// not_configured classification.
func TestResolveConnectionFetchesSecret(t *testing.T) {
	t.Parallel()
	m, apis := newConnFixture(t)
	ctx := context.Background()

	a, err := apis.CreateAPI(ctx, api.API{
		Type: "chat", Connection: "http://provider.test/v1", Protocol: "openai",
		Config: &api.APIConfig{SecretName: "missing"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "secretful", APIID: a.ID, Config: &api.ConnectionConfig{Model: "m"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	m.SetReplyDeps(nil, stubSecrets{err: storage.ErrNotFound})
	if _, err := m.resolveConnection(ctx, conn.ID, useChat); err == nil ||
		!errors.Is(err, apperr.ErrNotConfigured) {
		t.Fatalf("missing secret err = %v, want not_configured", err)
	}

	m.SetReplyDeps(nil, stubSecrets{value: "sk-1"})
	gen, err := m.resolveConnection(ctx, conn.ID, useChat)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if gen.secret != "sk-1" || gen.rc.Model != "m" {
		t.Fatalf("generation = %+v", gen)
	}
}
