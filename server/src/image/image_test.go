package image_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/image"
)

// testPNG is a minimal valid 1x1 PNG.
var testPNG = func() []byte {
	data, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=")
	return data
}()

// testWebP and testGIF carry the signatures the sniffing checks.
var testWebP = func() []byte {
	data := make([]byte, 30)
	copy(data, "RIFF")
	copy(data[8:], "WEBPVP8 ")
	return data
}()

var testGIF = []byte("GIF89a\x01\x00\x01\x00\x00\x00\x00;")

// TestOpenAIImagesRequest pins the request shape, auth, extra headers,
// and raw-body merge.
func TestOpenAIImagesRequest(t *testing.T) {
	t.Parallel()
	var got map[string]any
	var gotAuth, gotHeader string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/images/generations" {
			t.Errorf("path = %q", r.URL.Path)
		}
		gotAuth = r.Header.Get("Authorization")
		gotHeader = r.Header.Get("X-Extra")
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &got)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(testPNG)}},
		})
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{
		Connection: srv.URL, Model: "img-1", AuthScheme: "bearer",
		Headers: map[string]string{"X-Extra": "yes"},
	}
	opts := api.ImageOptions{
		Path:        "/images/generations",
		RequestJSON: []byte(`{"quality":"high","n":2}`),
	}
	res, err := (&image.OpenAIImages{}).Generate(context.Background(), rc, "sk-secret", image.Request{
		Prompt: "a cat", Negative: "blurry", Width: 512, Height: 768,
		Steps: 20, CFG: 7, Seed: 9,
	}, opts)
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if string(res.Bytes) != string(testPNG) || res.MIME != "image/png" {
		t.Fatalf("result = %+v", res)
	}
	if res.Width != 512 || res.Height != 768 || res.Seed != 9 {
		t.Fatalf("result dimensions = %+v", res)
	}
	if gotAuth != "Bearer sk-secret" || gotHeader != "yes" {
		t.Fatalf("auth = %q header = %q", gotAuth, gotHeader)
	}
	if got["model"] != "img-1" || got["prompt"] != "a cat" || got["negative_prompt"] != "blurry" {
		t.Fatalf("body = %+v", got)
	}
	if got["size"] != "512x768" || got["steps"] != float64(20) || got["cfg_scale"] != float64(7) || got["seed"] != float64(9) {
		t.Fatalf("body variables = %+v", got)
	}
	// RequestJSON merges last and wins.
	if got["quality"] != "high" || got["n"] != float64(2) {
		t.Fatalf("raw body merge = %+v", got)
	}
}

// TestOpenAIImagesURLResult pins fetching a provider-returned URL and
// inheriting its content type.
func TestOpenAIImagesURLResult(t *testing.T) {
	t.Parallel()
	var base string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/images/generations":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]string{{"url": base + "/asset.jpg"}},
			})
		case "/asset.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("\xff\xd8\xff\xe0jpeg-bytes"))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	base = srv.URL

	rc := api.ResolvedConnection{Connection: srv.URL, Model: "img-1", AuthScheme: "none"}
	res, err := (&image.OpenAIImages{}).Generate(context.Background(), rc, "", image.Request{Prompt: "p"}, api.ImageOptions{})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if string(res.Bytes) != "\xff\xd8\xff\xe0jpeg-bytes" || res.MIME != "image/jpeg" {
		t.Fatalf("result = %+v", res)
	}
}

// TestOpenAIImagesError pins provider error surfacing.
func TestOpenAIImagesError(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Retry-After", "7")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, `{"error":"rate limited"}`)
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{Connection: srv.URL, Model: "img-1", AuthScheme: "x-api-key"}
	_, err := (&image.OpenAIImages{}).Generate(context.Background(), rc, "key", image.Request{Prompt: "p"}, api.ImageOptions{})
	if err == nil {
		t.Fatal("expected error")
	}
	httpErr, ok := err.(*api.HTTPError)
	if !ok {
		t.Fatalf("error type = %T", err)
	}
	if httpErr.StatusCode != http.StatusTooManyRequests || httpErr.RetryAfter != 7*time.Second {
		t.Fatalf("http error = %+v", httpErr)
	}
}

// TestNativeChatRequest pins the native chat-completions shape: image
// modality, messages, negative-as-instruction, and the raw-body merge.
func TestNativeChatRequest(t *testing.T) {
	t.Parallel()
	var got map[string]any
	var gotPath, gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		body, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(body, &got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"images":[{"image_url":{"url":"data:image/png;base64,`+
			base64.StdEncoding.EncodeToString(testPNG)+`"}}]}}]}`)
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{Connection: srv.URL, Model: "gpt-image", AuthScheme: "bearer"}
	opts := api.ImageOptions{RequestJSON: []byte(`{"quality":"high","n":2}`)}
	res, err := (&image.NativeChat{}).GenerateNative(context.Background(), rc, "sk-secret",
		image.Request{Prompt: "ignored when messages exist", Negative: "blurry", Width: 512, Height: 512},
		opts, []api.Message{{Role: "user", Content: "draw the scene"}})
	if err != nil {
		t.Fatalf("GenerateNative: %v", err)
	}
	if string(res.Bytes) != string(testPNG) || res.MIME != "image/png" {
		t.Fatalf("result = %+v", res)
	}
	if res.Width != 512 || res.Height != 512 {
		t.Fatalf("dimensions = %+v", res)
	}
	if gotPath != "/chat/completions" || gotAuth != "Bearer sk-secret" {
		t.Fatalf("path = %q auth = %q", gotPath, gotAuth)
	}
	if got["model"] != "gpt-image" {
		t.Fatalf("model = %+v", got["model"])
	}
	modalities, _ := got["modalities"].([]any)
	if len(modalities) != 2 || modalities[0] != "image" || modalities[1] != "text" {
		t.Fatalf("modalities = %+v", got["modalities"])
	}
	msgs, _ := got["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("messages = %+v", got["messages"])
	}
	first, _ := msgs[0].(map[string]any)
	second, _ := msgs[1].(map[string]any)
	if first["content"] != "draw the scene" {
		t.Fatalf("user message = %+v", first)
	}
	if second["role"] != "system" || !strings.Contains(second["content"].(string), "blurry") {
		t.Fatalf("negative message = %+v", second)
	}
	// RequestJSON merges last and wins over the defaults.
	if got["quality"] != "high" || got["n"] != float64(2) {
		t.Fatalf("raw body merge = %+v", got)
	}
}

// TestNativeChatContentPart pins an image part inside content[].
func TestNativeChatContentPart(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":[
			{"type":"text","text":"here"},
			{"type":"image_url","image_url":{"url":"data:image/webp;base64,`+
			base64.StdEncoding.EncodeToString(testWebP)+`"}}
		]}}]}`)
	}))
	t.Cleanup(srv.Close)

	res, err := (&image.NativeChat{}).GenerateNative(context.Background(),
		api.ResolvedConnection{Connection: srv.URL, Model: "m", AuthScheme: "none"}, "",
		image.Request{Prompt: "p"}, api.ImageOptions{}, nil)
	if err != nil {
		t.Fatalf("GenerateNative: %v", err)
	}
	if string(res.Bytes) != string(testWebP) || res.MIME != "image/webp" {
		t.Fatalf("result = %+v", res)
	}
}

// TestNativeChatStringDataURL pins string content that is itself a data URL.
func TestNativeChatStringDataURL(t *testing.T) {
	t.Parallel()
	data := "data:image/gif;base64," + base64.StdEncoding.EncodeToString(testGIF)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{"message": map[string]any{"content": data}}},
		})
	}))
	t.Cleanup(srv.Close)

	res, err := (&image.NativeChat{}).GenerateNative(context.Background(),
		api.ResolvedConnection{Connection: srv.URL, Model: "m", AuthScheme: "none"}, "",
		image.Request{Prompt: "p"}, api.ImageOptions{}, nil)
	if err != nil {
		t.Fatalf("GenerateNative: %v", err)
	}
	if string(res.Bytes) != string(testGIF) || res.MIME != "image/gif" {
		t.Fatalf("result = %+v", res)
	}
}

// TestNativeChatNoImage pins the explicit error when a provider replies with
// text only.
func TestNativeChatNoImage(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"I cannot draw that."}}]}`)
	}))
	t.Cleanup(srv.Close)

	_, err := (&image.NativeChat{}).GenerateNative(context.Background(),
		api.ResolvedConnection{Connection: srv.URL, Model: "m", AuthScheme: "none"}, "",
		image.Request{Prompt: "p"}, api.ImageOptions{}, nil)
	if err == nil || !strings.Contains(err.Error(), "no image") {
		t.Fatalf("error = %v", err)
	}
}

// TestOpenAIImagesSniffsBase64MIME pins A-06: the decoded bytes decide the
// MIME type, not a hard-coded image/png.
func TestOpenAIImagesSniffsBase64MIME(t *testing.T) {
	t.Parallel()
	jpeg := []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01, 0x01, 0x00}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString(jpeg)}},
		})
	}))
	t.Cleanup(srv.Close)
	res, err := (&image.OpenAIImages{}).Generate(context.Background(),
		api.ResolvedConnection{Connection: srv.URL, Model: "m", AuthScheme: "none"},
		"", image.Request{Prompt: "p"}, api.ImageOptions{})
	if err != nil {
		t.Fatalf("Generate: %v", err)
	}
	if res.MIME != "image/jpeg" || string(res.Bytes) != string(jpeg) {
		t.Fatalf("result = %+v", res)
	}
}

// TestOpenAIImagesRejectsNonImageBase64 pins the same sniff on garbage.
func TestOpenAIImagesRejectsNonImageBase64(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString([]byte("<html>not an image</html>"))}},
		})
	}))
	t.Cleanup(srv.Close)
	if _, err := (&image.OpenAIImages{}).Generate(context.Background(),
		api.ResolvedConnection{Connection: srv.URL, Model: "m", AuthScheme: "none"},
		"", image.Request{Prompt: "p"}, api.ImageOptions{}); err == nil {
		t.Fatal("non-image base64 should be rejected")
	}
}
