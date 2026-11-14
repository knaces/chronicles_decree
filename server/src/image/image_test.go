package image_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/image"
)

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
			"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString([]byte("png-bytes"))}},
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
	if string(res.Bytes) != "png-bytes" || res.MIME != "image/png" {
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
			_, _ = w.Write([]byte("jpeg-bytes"))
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
	if string(res.Bytes) != "jpeg-bytes" || res.MIME != "image/jpeg" {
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

// TestNativeStub pins the explicit not-implemented path.
func TestNativeStub(t *testing.T) {
	t.Parallel()
	_, err := (image.NativeStub{}).GenerateNative(context.Background(),
		api.ResolvedConnection{Type: "multimodal"}, "", image.Request{Prompt: "p"}, api.ImageOptions{}, nil)
	if err == nil {
		t.Fatal("native stub should report not implemented")
	}
}
