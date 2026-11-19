package chat_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// TestGenerateEntityImageFallback pins the no-textgen path: metadata builds
// the prompt, the configured image driver runs, and bytes are returned
// without touching the chat store.
func TestGenerateEntityImageFallback(t *testing.T) {
	t.Parallel()
	var promptSeen string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Prompt string `json:"prompt"`
		}
		_ = json.Unmarshal(body, &req)
		promptSeen = req.Prompt
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"` + base64.StdEncoding.EncodeToString([]byte("generated-bytes")) + `"}]}`))
	}))
	t.Cleanup(srv.Close)

	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	apis := api.New(store)
	apiRow, err := apis.CreateAPI(ctx, api.API{
		Type: "image", Name: "mock", Connection: srv.URL, Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "target", APIID: apiRow.ID, Provider: "mock",
		Config: &api.ConnectionConfig{
			Model:  "img-1",
			Params: map[string]any{api.SectionImage: map[string]any{"path": "/images/generations"}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{
		Name: "User",
		Config: map[string]any{
			"image": map[string]any{
				"image_connection": float64(conn.ID),
				"image_style":      "watercolor",
			},
		},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}

	m := chat.New(store, nil, apis, nil)
	m.SetCharacterDeps(nil, users)
	result, err := m.GenerateEntityImage(ctx, chat.EntityImageRequest{
		Kind: "character", Name: "Mira", Note: "Scout", Description: "Red hair.",
		Tags: []string{"dune"}, Prompt: "for {{user}} in {{universe}} as {{self}}",
		Universe: "LIES",
	})
	if err != nil {
		t.Fatalf("GenerateEntityImage: %v", err)
	}
	if string(result.Bytes) != "generated-bytes" || result.MIME != "image/png" {
		t.Fatalf("result = %+v", result)
	}
	for _, want := range []string{"Portrait of Mira", "Red hair.", "dune", "watercolor", "for User in LIES as Mira"} {
		if !strings.Contains(promptSeen, want) {
			t.Fatalf("prompt missing %q: %q", want, promptSeen)
		}
	}
	if strings.Contains(promptSeen, "{{user}}") || strings.Contains(promptSeen, "{{universe}}") {
		t.Fatalf("macros left literal: %q", promptSeen)
	}
	if !strings.Contains(result.Prompt, "watercolor") {
		t.Fatalf("returned prompt = %q", result.Prompt)
	}
}

// TestGenerateEntityImageRequiresConnection pins the not-configured error.
func TestGenerateEntityImageRequiresConnection(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	users := user.New(store)
	if _, err := users.Update(context.Background(), user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m := chat.New(store, nil, api.New(store), nil)
	m.SetCharacterDeps(nil, users)
	if _, err := m.GenerateEntityImage(context.Background(), chat.EntityImageRequest{Name: "Mira"}); err == nil {
		t.Fatal("missing image connection should fail")
	}
}
