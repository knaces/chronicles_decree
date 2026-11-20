package chat_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

func newEntityImageStack(t *testing.T) (*chat.Manager, *api.Manager, *user.Manager, *storage.Manager) {
	t.Helper()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ctx := context.Background()
	apis := api.New(store)
	users := user.New(store)
	if _, err := users.Update(ctx, user.Profile{Name: "User"}); err != nil {
		t.Fatalf("profile: %v", err)
	}
	m := chat.New(store, nil, apis, nil)
	m.SetCharacterDeps(nil, users)
	return m, apis, users, store
}

func createEntityConnection(t *testing.T, apis *api.Manager, apiType, connType, baseURL, model string, cfg *api.ConnectionConfig) api.Connection {
	t.Helper()
	ctx := context.Background()
	row, err := apis.CreateAPI(ctx, api.API{
		Name: apiType, Protocol: "openai", Connection: baseURL,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	if cfg == nil {
		cfg = &api.ConnectionConfig{}
	}
	cfg.Model = model
	conn, err := apis.CreateConnection(ctx, api.Connection{
		Type: connType, Name: connType, APIID: row.ID, Provider: "mock", Config: cfg,
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	return conn
}

func setEntityImageProfile(t *testing.T, users *user.Manager, image map[string]any) {
	t.Helper()
	ctx := context.Background()
	if _, err := users.Update(ctx, user.Profile{
		Name:   "User",
		Config: map[string]any{"image": image},
	}); err != nil {
		t.Fatalf("profile: %v", err)
	}
}

// TestGenerateEntityImageTextgen pins the two-step entity path: textgen
// builds the prompt, the image template applies, and macros reach both the
// textgen messages and the final request.
func TestGenerateEntityImageTextgen(t *testing.T) {
	t.Parallel()
	m, apis, users, _ := newEntityImageStack(t)

	var mu sync.Mutex
	var imagePrompt, imageNegative string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Prompt   string `json:"prompt"`
			Negative string `json:"negative_prompt"`
		}
		_ = json.Unmarshal(body, &req)
		mu.Lock()
		imagePrompt, imageNegative = req.Prompt, req.Negative
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"` +
			base64.StdEncoding.EncodeToString([]byte("two-step-bytes")) + `"}]}`))
	}))
	t.Cleanup(srv.Close)

	imageConn := createEntityConnection(t, apis, "image", "image", srv.URL, "img-1",
		&api.ConnectionConfig{Params: map[string]any{api.SectionImage: map[string]any{"path": "/images/generations"}}})
	textConn := createEntityConnection(t, apis, "image_textgen", "image_textgen", srv.URL, "text-1", nil)
	setEntityImageProfile(t, users, map[string]any{
		"image_connection":      float64(imageConn.ID),
		"image_text_connection": float64(textConn.ID),
		"image_prompt":          "cinematic, {{prompt}}",
		"image_negativeprompt":  "avoid {{prompt}}",
		"image_textgen_pre":     "Describe the subject.",
		"image_textgen_post":    "Render it.",
		"image_style":           "ink",
	})

	tr := &lockedTransport{reply: "a moonlit knight"}
	m.SetReplyDeps(tr, fakeSecrets{})
	result, err := m.GenerateEntityImage(context.Background(), chat.EntityImageRequest{
		Kind: "character", Name: "Mira", Note: "Scout", Description: "Red hair.",
		Tags: []string{"dune"}, Prompt: "for {{user}} in {{universe}} as {{self}}",
		Universe: "LIES",
	})
	if err != nil {
		t.Fatalf("GenerateEntityImage: %v", err)
	}
	if string(result.Bytes) != "two-step-bytes" || result.MIME != "image/png" {
		t.Fatalf("result = %+v", result)
	}
	if tr.callCount() != 1 {
		t.Fatalf("textgen calls = %d, want 1", tr.callCount())
	}
	msgs := tr.call(0)
	if len(msgs) < 2 || msgs[0].Role != "system" || !strings.Contains(msgs[0].Content, "Describe the subject.") {
		t.Fatalf("textgen messages = %+v", msgs)
	}
	last := msgs[len(msgs)-1]
	for _, want := range []string{"Name: Mira", "Red hair.", "dune", "Render it.", "for User in LIES as Mira"} {
		if !strings.Contains(last.Content, want) {
			t.Fatalf("textgen tail missing %q: %q", want, last.Content)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if imagePrompt != "cinematic, a moonlit knight" || imageNegative != "avoid a moonlit knight" {
		t.Fatalf("image request = prompt %q negative %q", imagePrompt, imageNegative)
	}
	if result.Prompt != "cinematic, a moonlit knight" || result.Negative != "avoid a moonlit knight" {
		t.Fatalf("returned prompt = %+v", result)
	}
}

// TestGenerateEntityImageNative pins the native entity path: one chat
// request with the image modality and metadata, no textgen transport.
func TestGenerateEntityImageNative(t *testing.T) {
	t.Parallel()
	m, apis, users, _ := newEntityImageStack(t)

	var mu sync.Mutex
	var paths []string
	var modalities []any
	var contents []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var decoded struct {
			Modalities []any `json:"modalities"`
			Messages   []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(body, &decoded)
		mu.Lock()
		paths = append(paths, r.URL.Path)
		modalities = decoded.Modalities
		for _, msg := range decoded.Messages {
			contents = append(contents, msg.Content)
		}
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"images":[{"image_url":{"url":"data:image/png;base64,`+
			base64.StdEncoding.EncodeToString([]byte("native-bytes"))+`"}}]}}]}`)
	}))
	t.Cleanup(srv.Close)

	conn := createEntityConnection(t, apis, "multimodal", "multimodal", srv.URL, "native-1",
		&api.ConnectionConfig{Multimodal: api.MultimodalCapabilities{Image: true}})
	setEntityImageProfile(t, users, map[string]any{
		"image_connection":     float64(conn.ID),
		"image_style":          "ink",
		"image_negativeprompt": "blurry",
	})

	result, err := m.GenerateEntityImage(context.Background(), chat.EntityImageRequest{
		Kind: "character", Name: "Mira", Note: "Scout", Description: "Red hair.",
		Tags: []string{"dune"}, Prompt: "for {{user}} in {{universe}} as {{self}}",
		Universe: "LIES",
	})
	if err != nil {
		t.Fatalf("GenerateEntityImage: %v", err)
	}
	if string(result.Bytes) != "native-bytes" || result.MIME != "image/png" {
		t.Fatalf("result = %+v", result)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(paths) != 1 || paths[0] != "/chat/completions" {
		t.Fatalf("provider paths = %+v", paths)
	}
	if len(modalities) != 2 || modalities[0] != "image" || modalities[1] != "text" {
		t.Fatalf("modalities = %+v", modalities)
	}
	joined := strings.Join(contents, "\n")
	for _, want := range []string{"Create an image of this character portrait.", "Name: Mira", "Red hair.", "dune", "for User in LIES as Mira"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("native messages missing %q: %q", want, joined)
		}
	}
	if !strings.Contains(result.Prompt, "Portrait of Mira") || result.Negative != "blurry" {
		t.Fatalf("returned prompt = %+v", result)
	}
}
