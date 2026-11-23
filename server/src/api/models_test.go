package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestListModels covers envelope/bare-array decoding, auth, and the
// provider-error path used by the settings model picker.
func TestListModels(t *testing.T) {
	t.Parallel()

	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		switch r.URL.Path {
		case "/envelope/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"zeta"},{"id":"alpha","owned_by":"acme"},{"id":""}]}`))
		case "/bare/models":
			_, _ = w.Write([]byte(`[{"id":"beta"}]`))
		case "/bad/models":
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad key"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	client := NewClient()
	ctx := context.Background()

	models, err := client.ListModels(ctx,
		ResolvedConnection{Connection: srv.URL + "/envelope", AuthScheme: "bearer"}, "secret-key")
	if err != nil {
		t.Fatalf("ListModels envelope: %v", err)
	}
	if len(models) != 2 || models[0].ID != "alpha" || models[1].ID != "zeta" {
		t.Fatalf("models = %+v, want sorted alpha,zeta", models)
	}
	if models[0].OwnedBy != "acme" {
		t.Fatalf("owned_by = %q", models[0].OwnedBy)
	}
	if auth != "Bearer secret-key" {
		t.Fatalf("auth header = %q", auth)
	}

	bare, err := client.ListModels(ctx,
		ResolvedConnection{Connection: srv.URL + "/bare", AuthScheme: "none"}, "")
	if err != nil {
		t.Fatalf("ListModels bare: %v", err)
	}
	if len(bare) != 1 || bare[0].ID != "beta" {
		t.Fatalf("bare models = %+v", bare)
	}

	if _, err := client.ListModels(ctx,
		ResolvedConnection{Connection: srv.URL + "/bad", AuthScheme: "bearer"}, "nope"); err == nil {
		t.Fatal("provider 401 should fail")
	} else if !strings.Contains(err.Error(), "401") || !strings.Contains(err.Error(), "bad key") {
		t.Fatalf("error = %v, want status + body", err)
	}
}

// TestInferMode classifies id-only catalogs without letting chat prefixes
// swallow the image/audio/embedding families.
func TestInferMode(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"gpt-4o-mini":                     "chat",
		"openai/gpt-4o":                   "chat",
		"o3-mini":                         "chat",
		"claude-3-5-sonnet":               "chat",
		"anthropic/claude-opus-4":         "chat",
		"meta-llama/Llama-3.1-70B":        "chat",
		"qwen2.5-72b-instruct":            "chat",
		"gemini-2.0-flash":                "chat",
		"grok-4":                          "chat",
		"dall-e-3":                        "image_generation",
		"gpt-image-1":                     "image_generation",
		"qwen-image":                      "image_generation",
		"stabilityai/stable-diffusion-xl": "image_generation",
		"flux.1-dev":                      "image_generation",
		"text-embedding-3-large":          "embedding",
		"nomic-embed-text":                "embedding",
		"bge-m3":                          "embedding",
		"omni-moderation-latest":          "moderation",
		"rerank-v3.5":                     "rerank",
		"whisper-1":                       "audio",
		"tts-1":                           "audio",
		// Audio-preview chat models still answer text; they stay in text
		// pickers (only audio-only families are inferred).
		"gpt-4o-audio-preview": "chat",
		"my-local-llm":         "",
		"":                     "",
	}
	for id, want := range cases {
		if got := InferMode(id); got != want {
			t.Fatalf("InferMode(%q) = %q, want %q", id, got, want)
		}
	}
}

// TestFilterModelsIDOnlyCatalog covers mixed catalogs without capability
// metadata: image/audio/embedding families leave the chat picker, an unknown
// local id stays usable for text, and the image picker keeps only images.
func TestFilterModelsIDOnlyCatalog(t *testing.T) {
	t.Parallel()
	ids := []string{
		"gpt-4o-mini", "dall-e-3", "gpt-image-1", "text-embedding-3-large",
		"whisper-1", "tts-1", "omni-moderation-latest", "my-local-llm",
	}
	models := make([]Model, 0, len(ids))
	for _, id := range ids {
		models = append(models, Model{ID: id})
	}
	if got := strings.Join(idsOf(FilterModelsForType(models, "chat")), ","); got != "gpt-4o-mini,my-local-llm" {
		t.Fatalf("chat filter = %s", got)
	}
	if got := strings.Join(idsOf(FilterModelsForType(models, "image")), ","); got != "dall-e-3,gpt-image-1" {
		t.Fatalf("image filter = %s", got)
	}
	for _, connType := range []string{"multimodal", "image_textgen"} {
		if got := strings.Join(idsOf(FilterModelsForType(models, connType)), ","); got != "gpt-4o-mini,my-local-llm" {
			t.Fatalf("%s filter = %s", connType, got)
		}
	}
}

// TestFilterModelsStrictWhenMapped pins that mode-mapped catalogs filter
// strictly: a chat-only catalog has no image models (the old lenient fallback
// returned everything when nothing matched).
func TestFilterModelsStrictWhenMapped(t *testing.T) {
	t.Parallel()
	models := []Model{{ID: "a", Mode: "chat"}, {ID: "b", Mode: "chat"}}
	if out := FilterModelsForType(models, "image"); len(out) != 0 {
		t.Fatalf("image filter on chat catalog = %+v", out)
	}
	if out := FilterModelsForType(models, "chat"); len(out) != 2 {
		t.Fatalf("chat filter = %+v", out)
	}
}

func idsOf(models []Model) []string {
	out := make([]string, 0, len(models))
	for _, model := range models {
		out = append(out, model.ID)
	}
	return out
}

// TestCheckHealth classifies reachable, auth, and unreachable probes.
func TestCheckHealth(t *testing.T) {
	t.Parallel()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") == "Bearer bad" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"bad key"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"a"},{"id":"b"}]}`))
	}))
	t.Cleanup(srv.Close)

	client := NewClient()
	ctx := context.Background()

	ok := client.CheckHealth(ctx, ResolvedConnection{Connection: srv.URL, AuthScheme: "bearer"}, "good")
	if !ok.OK || !ok.Reachable || ok.Models != 2 {
		t.Fatalf("healthy result = %+v", ok)
	}

	auth := client.CheckHealth(ctx, ResolvedConnection{Connection: srv.URL, AuthScheme: "bearer"}, "bad")
	if auth.OK || !auth.Reachable || !strings.Contains(auth.Error, "401") {
		t.Fatalf("auth result = %+v", auth)
	}

	dead := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	deadURL := dead.URL
	dead.Close()
	down := client.CheckHealth(ctx, ResolvedConnection{Connection: deadURL, AuthScheme: "none"}, "")
	if down.OK || down.Reachable {
		t.Fatalf("down result = %+v", down)
	}
}

// TestResolvedModelsPathForPreset pins B-14: an explicit ?type= on a generic
// OpenAI row refined to a preset keeps the preset catalog path.
func TestResolvedModelsPathForPreset(t *testing.T) {
	t.Parallel()
	rc := ResolvedConnection{API: ProviderOpenAI, EffectiveProvider: ProviderNanoGPT}
	if got := rc.ModelsPathFor("chat"); got != "/api/v1/models?detailed=true" {
		t.Fatalf("refined chat path = %q", got)
	}
	if got := rc.ModelsPathFor("image"); got != "/api/v1/image-models" {
		t.Fatalf("refined image path = %q", got)
	}
	if got := (ResolvedConnection{API: ProviderNanoGPT}).ModelsPathFor("image"); got != "/api/v1/image-models" {
		t.Fatalf("explicit preset image path = %q", got)
	}
	if got := (ResolvedConnection{API: ProviderOpenAI}).ModelsPathFor("chat"); got != "/models" {
		t.Fatalf("plain openai path = %q", got)
	}
}
