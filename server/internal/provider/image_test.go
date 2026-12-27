package provider_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

const testPNGBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

func testPNGBytes(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString(testPNGBase64)
	if err != nil {
		t.Fatalf("decode test png: %v", err)
	}
	return data
}

func newImageTestConnection(t *testing.T, env *testEnv, ctx context.Context, baseURL, connType, options string) provider.Connection {
	t.Helper()
	apiInput := validAPIInput()
	apiInput.BaseURL = baseURL
	apiRow, err := env.m.CreateAPI(ctx, apiInput)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Name = "image-conn"
	connInput.Type = connType
	connInput.Model = "img-model"
	connInput.Tokenizer = "rune"
	if options != "" {
		connInput.Options = json.RawMessage(options)
	}
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	return conn
}

func TestImageBackendForClassification(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		snap     provider.ConnectionSnapshot
		want     provider.ImageBackend
		wantCode apperr.Code
	}{
		{"image openai", provider.ConnectionSnapshot{Type: "image", Protocol: api.ProtocolOpenAI}, provider.ImageBackendOpenAI, ""},
		{"image openrouter", provider.ConnectionSnapshot{Type: "image", Protocol: api.ProtocolOpenRouter}, provider.ImageBackendOpenAI, ""},
		{"image nanogpt", provider.ConnectionSnapshot{Type: "image", Protocol: api.ProtocolNanoGPT}, provider.ImageBackendOpenAI, ""},
		{"chat openai", provider.ConnectionSnapshot{Type: "chat", Protocol: api.ProtocolOpenAI}, provider.ImageBackendNativeChat, ""},
		{"chat mixed case", provider.ConnectionSnapshot{Type: " CHAT ", Protocol: " OpenRouter "}, provider.ImageBackendNativeChat, ""},
		{"kobold chat", provider.ConnectionSnapshot{Type: "chat", Protocol: api.ProtocolKoboldCpp}, "", apperr.CodeNotConfigured},
		{"kobold image", provider.ConnectionSnapshot{Type: "image", Protocol: api.ProtocolKoboldCpp}, provider.ImageBackendLocal, ""},
		{"image comfyui", provider.ConnectionSnapshot{Type: "image", Protocol: api.ProtocolComfyUI}, provider.ImageBackendLocal, ""},
		{"chat comfyui", provider.ConnectionSnapshot{Type: "chat", Protocol: api.ProtocolComfyUI}, "", apperr.CodeNotConfigured},
		{"unknown protocol", provider.ConnectionSnapshot{Type: "image", Protocol: "bogus"}, "", apperr.CodeNotConfigured},
		{"unknown type", provider.ConnectionSnapshot{Type: "tts", Protocol: api.ProtocolOpenAI}, "", apperr.CodeValidation},
		{"empty type", provider.ConnectionSnapshot{Protocol: api.ProtocolOpenAI}, "", apperr.CodeValidation},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := provider.ImageBackendFor(tc.snap)
			if tc.wantCode != "" {
				if !apperr.Is(err, tc.wantCode) {
					t.Fatalf("err = %v, want %s", err, tc.wantCode)
				}
				return
			}
			if err != nil {
				t.Fatalf("ImageBackendFor: %v", err)
			}
			if got != tc.want {
				t.Fatalf("backend = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGenerateImageOpenAIBodyPrecedenceAndDecode(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var requests int32
	var gotPath string
	var gotBody map[string]any
	png := testPNGBytes(t)
	response := `{"id":"img-1","data":[{"b64_json":"` + testPNGBase64 + `","revised_prompt":"nice"}],"usage":{"prompt_tokens":1,"completion_tokens":2}}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		gotPath = r.URL.Path
		gotBody = nil
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, response)
	}))
	t.Cleanup(srv.Close)
	conn := newImageTestConnection(t, env, ctx, srv.URL, "image",
		`{"size":"256x256","steps":20,"cfg":7.5,"negative_prompt":"blurry","seed":42,"quality":"hd","style":"vivid","response_format":"url","extra_params":{"custom":"x","quality":"ultra"}}`)
	result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
		ConnectionID: conn.ID,
		Prompt:       "  a cat  ",
		Negative:     "bad hands",
		Width:        512,
		Height:       768,
		Steps:        30,
		CFG:          float64Ptr(9),
		Quality:      "",
		Style:        "",
	})
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if atomic.LoadInt32(&requests) != 1 {
		t.Fatalf("requests = %d, want 1", requests)
	}
	if gotPath != "/images/generations" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotBody["model"] != "img-model" || gotBody["prompt"] != "a cat" || gotBody["n"] != float64(1) {
		t.Fatalf("body core = %v", gotBody)
	}
	if gotBody["response_format"] != "url" || gotBody["negative_prompt"] != "bad hands" ||
		gotBody["size"] != "512x768" || gotBody["steps"] != float64(30) ||
		gotBody["cfg_scale"] != float64(9) || gotBody["seed"] != float64(42) {
		t.Fatalf("body overrides = %v", gotBody)
	}
	if gotBody["style"] != "vivid" || gotBody["quality"] != "ultra" || gotBody["custom"] != "x" {
		t.Fatalf("body option/extra merge = %v", gotBody)
	}
	if _, ok := gotBody["messages"]; ok {
		t.Fatalf("image body leaked messages: %v", gotBody)
	}
	if _, ok := gotBody["stream"]; ok {
		t.Fatalf("image body leaked stream: %v", gotBody)
	}
	if result.Provider != api.ProtocolOpenAI || result.Model != "img-model" || result.ResponseID != "img-1" {
		t.Fatalf("result metadata = %+v", result)
	}
	if result.Usage == nil || result.Usage.PromptTokens != 1 || result.Usage.CompletionTokens != 2 || result.Usage.TotalTokens != 3 {
		t.Fatalf("usage = %+v", result.Usage)
	}
	if len(result.Images) != 1 {
		t.Fatalf("images = %+v", result.Images)
	}
	image := result.Images[0]
	if !bytes.Equal(image.Data, png) || image.MIME != "image/png" || image.RevisedPrompt != "nice" {
		t.Fatalf("decoded image = mime=%q revised=%q len=%d", image.MIME, image.RevisedPrompt, len(image.Data))
	}
}

func TestGenerateImageDefaultsAndConnectionDimensions(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("minimal defaults", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var gotBody map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotBody = nil
			_ = json.NewDecoder(r.Body).Decode(&gotBody)
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testPNGBase64+`"}]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "minimal",
		}); err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if gotBody["model"] != "img-model" || gotBody["prompt"] != "minimal" ||
			gotBody["n"] != float64(1) || gotBody["response_format"] != "b64_json" {
			t.Fatalf("body defaults = %v", gotBody)
		}
		for _, absent := range []string{"negative_prompt", "size", "steps", "cfg_scale", "seed", "quality", "style", "messages", "stream"} {
			if _, exists := gotBody[absent]; exists {
				t.Fatalf("unexpected body key %q: %v", absent, gotBody)
			}
		}
	})

	t.Run("connection width and height build size", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var gotBody map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotBody = nil
			_ = json.NewDecoder(r.Body).Decode(&gotBody)
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testPNGBase64+`"}]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", `{"width":640,"height":480}`)
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "size",
		}); err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if gotBody["size"] != "640x480" {
			t.Fatalf("size = %v", gotBody["size"])
		}
	})
}

func TestGenerateImageURLResultAndDataURL(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	png := testPNGBytes(t)

	t.Run("http url result with local upstream", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var fetches int32
		imageSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&fetches, 1)
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write(png)
		}))
		t.Cleanup(imageSrv.Close)
		var upstreamBody map[string]any
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = json.NewDecoder(r.Body).Decode(&upstreamBody)
			_, _ = io.WriteString(w, `{"data":[{"url":"`+imageSrv.URL+`/result.png","revised_prompt":"fetched"}]}`)
		}))
		t.Cleanup(upstream.Close)
		conn := newImageTestConnection(t, env, ctx, upstream.URL, "image", "")
		result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "url",
		})
		if err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if upstreamBody["response_format"] != "b64_json" || upstreamBody["n"] != float64(1) {
			t.Fatalf("upstream body = %v", upstreamBody)
		}
		if atomic.LoadInt32(&fetches) != 1 || len(result.Images) != 1 {
			t.Fatalf("fetches=%d images=%+v", fetches, result.Images)
		}
		if !bytes.Equal(result.Images[0].Data, png) || result.Images[0].MIME != "image/png" || result.Images[0].RevisedPrompt != "fetched" {
			t.Fatalf("image = %+v", result.Images[0])
		}
	})

	t.Run("data url result", func(t *testing.T) {
		env := newTestEnv(t, nil)
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"data":[{"url":"data:image/png;base64,`+testPNGBase64+`"}]}`)
		}))
		t.Cleanup(upstream.Close)
		conn := newImageTestConnection(t, env, ctx, upstream.URL, "image", "")
		result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "dataurl",
		})
		if err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if len(result.Images) != 1 || !bytes.Equal(result.Images[0].Data, png) || result.Images[0].MIME != "image/png" {
			t.Fatalf("image = %+v", result.Images)
		}
	})

	t.Run("non image payload returns sniffed bytes for executor validation", func(t *testing.T) {
		env := newTestEnv(t, nil)
		upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"aGVsbG8="}]}`)
		}))
		t.Cleanup(upstream.Close)
		conn := newImageTestConnection(t, env, ctx, upstream.URL, "image", "")
		result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "nonimage",
		})
		if err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if len(result.Images) != 1 || string(result.Images[0].Data) != "hello" ||
			result.Images[0].MIME != "text/plain; charset=utf-8" {
			t.Fatalf("non-image result = %+v", result.Images)
		}
	})
}

func TestGenerateImageNativeChatBackendAndShapes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	png := testPNGBytes(t)
	env := newTestEnv(t, nil)

	responses := map[string]string{
		"images-array":     `{"id":"native-1","choices":[{"message":{"content":"done","images":[{"type":"image_url","image_url":{"url":"data:image/png;base64,` + testPNGBase64 + `"}}]}}],"usage":{"prompt_tokens":3,"completion_tokens":4}}`,
		"images-url-bare":  `{"id":"native-2","choices":[{"message":{"images":[{"url":"` + testPNGBase64 + `"}]}}]}`,
		"content-parts":    `{"choices":[{"message":{"content":[{"type":"text","text":"scene"},{"type":"image","inline_data":{"mime_type":"image/png","data":"` + testPNGBase64 + `"}}]}}]}`,
		"content-data-url": `{"choices":[{"message":{"content":"data:image/png;base64,` + testPNGBase64 + `"}}]}`,
		"data-fallback":    `{"choices":[{"message":{"content":"no inline"}}],"data":[{"b64_json":"` + testPNGBase64 + `"}]}`,
	}
	var requestCount int32
	var gotPath string
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requestCount, 1)
		gotPath = r.URL.Path
		gotBody = nil
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		prompt := ""
		if msgs, ok := gotBody["messages"].([]any); ok && len(msgs) > 0 {
			if first, ok := msgs[0].(map[string]any); ok {
				prompt, _ = first["content"].(string)
			}
		}
		body, ok := responses[prompt]
		if !ok {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	conn := newImageTestConnection(t, env, ctx, srv.URL, "chat", `{"extra_params":{"foo":"bar"}}`)

	result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
		ConnectionID:   conn.ID,
		Prompt:         "images-array",
		Negative:       "ugly",
		Width:          512,
		Height:         512,
		Steps:          20,
		CFG:            float64Ptr(7),
		Seed:           int64Ptr(9),
		Size:           "999x999",
		Quality:        "hd",
		Style:          "vivid",
		ResponseFormat: "url",
	})
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if gotPath != "/chat/completions" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotBody["model"] != "img-model" || gotBody["n"] != float64(1) || gotBody["foo"] != "bar" || gotBody["stream"] != false {
		t.Fatalf("body base = %v", gotBody)
	}
	modalities, _ := gotBody["modalities"].([]any)
	if len(modalities) != 2 || modalities[0] != "image" || modalities[1] != "text" {
		t.Fatalf("modalities = %v", gotBody["modalities"])
	}
	msgs, _ := gotBody["messages"].([]any)
	if len(msgs) != 2 {
		t.Fatalf("messages = %v", gotBody["messages"])
	}
	user, _ := msgs[0].(map[string]any)
	system, _ := msgs[1].(map[string]any)
	if user["role"] != "user" || user["content"] != "images-array" ||
		system["role"] != "system" || system["content"] != "Avoid depicting: ugly" {
		t.Fatalf("messages = %v", msgs)
	}
	for _, absent := range []string{"size", "steps", "cfg_scale", "seed", "negative_prompt", "quality", "style", "response_format", "width", "height"} {
		if _, exists := gotBody[absent]; exists {
			t.Fatalf("native chat body leaked image field %q: %v", absent, gotBody)
		}
	}
	if result.Provider != api.ProtocolOpenAI || result.Model != "img-model" || result.ResponseID != "native-1" {
		t.Fatalf("result metadata = %+v", result)
	}
	if result.Usage == nil || result.Usage.PromptTokens != 3 || result.Usage.CompletionTokens != 4 || result.Usage.TotalTokens != 7 {
		t.Fatalf("usage = %+v", result.Usage)
	}
	if len(result.Images) != 1 || !bytes.Equal(result.Images[0].Data, png) || result.Images[0].MIME != "image/png" {
		t.Fatalf("image = %+v", result.Images)
	}

	for prompt := range responses {
		result, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       prompt,
		})
		if err != nil {
			t.Fatalf("%s GenerateImage: %v", prompt, err)
		}
		if len(result.Images) != 1 || !bytes.Equal(result.Images[0].Data, png) || result.Images[0].MIME != "image/png" {
			t.Fatalf("%s image = %+v", prompt, result.Images)
		}
	}
	// The request count proves the provider did not retry any call.
	if got := atomic.LoadInt32(&requestCount); got != int32(len(responses)+1) {
		t.Fatalf("requests = %d, want %d", got, len(responses)+1)
	}
}

func TestGenerateImageErrorsRetryAndResolution(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("upstream 429 details and no retry", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var requests int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&requests, 1)
			w.Header().Set("Retry-After", "2")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"rate limited","type":"rate_limit"}}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		_, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "retry",
		})
		if !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("err = %v, want upstream", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["retryable"] != true || ae.Details["retry_after"] != 2 || ae.Details["upstream_status"] != http.StatusTooManyRequests {
			t.Fatalf("details = %+v", ae.Details)
		}
		retryable, retryAfter := provider.ErrorRetry(err)
		if !retryable || retryAfter != 2*time.Second {
			t.Fatalf("ErrorRetry = %v %v", retryable, retryAfter)
		}
		if atomic.LoadInt32(&requests) != 1 {
			t.Fatalf("provider retried: requests = %d", requests)
		}
	})

	t.Run("failed result download not retryable", func(t *testing.T) {
		env := newTestEnv(t, nil)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			_, _ = io.WriteString(w, `{"data":[{"url":"http://`+r.Host+`/result.png"}]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		_, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{ConnectionID: conn.ID, Prompt: "download"})
		ae, ok := apperr.From(err)
		if !ok || ae.Details["upstream_status"] != http.StatusServiceUnavailable {
			t.Fatalf("err = %v, want the download failure", err)
		}
		if retryable, _ := provider.ErrorRetry(err); retryable {
			t.Fatal("a failed download would generate the image again")
		}
	})

	t.Run("upstream 401 not retryable", func(t *testing.T) {
		env := newTestEnv(t, nil)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"message":"bad key","type":"auth_error"}}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		_, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "auth",
		})
		if !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("err = %v, want upstream", err)
		}
		retryable, _ := provider.ErrorRetry(err)
		if retryable {
			t.Fatal("401 classified retryable")
		}
		ae, _ := apperr.From(err)
		if ae.Details["upstream_status"] != http.StatusUnauthorized {
			t.Fatalf("details = %+v", ae.Details)
		}
	})

	t.Run("empty images response maps to upstream", func(t *testing.T) {
		env := newTestEnv(t, nil)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"data":[]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		_, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "empty",
		})
		if !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("err = %v, want upstream", err)
		}
	})

	t.Run("resolution and validation errors", func(t *testing.T) {
		env := newTestEnv(t, nil)
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{Prompt: "x"}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("empty connection err = %v, want validation", err)
		}
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{ConnectionID: "missing", Prompt: "x"}); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("missing connection err = %v, want not_found", err)
		}

		koboldInput := validAPIInput()
		koboldInput.Protocol = api.ProtocolKoboldCpp
		koboldInput.BaseURL = "https://api.example.test/v1"
		koboldAPI, err := env.m.CreateAPI(ctx, koboldInput)
		if err != nil {
			t.Fatalf("CreateAPI kobold: %v", err)
		}
		connInput := validConnectionInput(koboldAPI.ID)
		connInput.Type = "chat"
		connInput.Tokenizer = "rune"
		koboldConn, err := env.m.CreateConnection(ctx, connInput)
		if err != nil {
			t.Fatalf("CreateConnection kobold: %v", err)
		}
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: koboldConn.ID,
			Prompt:       "x",
		}); !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("kobold err = %v, want not_configured", err)
		}

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testPNGBase64+`"}]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "   ",
		}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("empty prompt err = %v, want validation", err)
		}
	})

	t.Run("canceled context surfaces typed error", func(t *testing.T) {
		env := newTestEnv(t, nil)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
		runCtx, cancel := context.WithCancel(ctx)
		cancel()
		_, err := env.m.GenerateImage(runCtx, provider.GenerateImageRequest{
			ConnectionID: conn.ID,
			Prompt:       "cancel",
		})
		if !errors.Is(err, context.Canceled) && !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("canceled err = %v", err)
		}
	})
}

func TestGenerateImageCustomHeadersAndSecret(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	if _, err := env.sec.Set(ctx, "img-key", "sk-image-secret", "work"); err != nil {
		t.Fatalf("secret Set: %v", err)
	}
	var gotAuth, gotAPIHeader, gotConnHeader string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotAPIHeader = r.Header.Get("X-API")
		gotConnHeader = r.Header.Get("X-Conn")
		_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testPNGBase64+`"}]}`)
	}))
	t.Cleanup(srv.Close)
	apiInput := validAPIInput()
	apiInput.BaseURL = srv.URL
	apiInput.SecretName = "img-key"
	apiInput.ExtraHeaders = map[string]string{"X-API": "api", "X-Shared": "api"}
	apiRow, err := env.m.CreateAPI(ctx, apiInput)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Type = "image"
	connInput.Tokenizer = "rune"
	connInput.ExtraHeaders = map[string]string{"X-Conn": "conn", "X-Shared": "conn"}
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
		ConnectionID: conn.ID,
		Prompt:       "headers",
	}); err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if gotAuth != "Bearer sk-image-secret" || gotAPIHeader != "api" || gotConnHeader != "conn" {
		t.Fatalf("auth=%q api=%q conn=%q", gotAuth, gotAPIHeader, gotConnHeader)
	}
}

func TestGenerateImageProviderNoSilentFallback(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	// A chat-type connection pointed at a chat-only protocol must fail typed
	// and never issue a request.
	var requests int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		_, _ = io.WriteString(w, `{}`)
	}))
	t.Cleanup(srv.Close)
	apiInput := validAPIInput()
	apiInput.Protocol = api.ProtocolKoboldCpp
	apiInput.BaseURL = srv.URL
	apiRow, err := env.m.CreateAPI(ctx, apiInput)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Type = "chat"
	connInput.Tokenizer = "rune"
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	_, err = env.m.GenerateImage(ctx, provider.GenerateImageRequest{
		ConnectionID: conn.ID,
		Prompt:       "draw",
	})
	if !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("err = %v, want not_configured", err)
	}
	if strings.Contains(err.Error(), "status") {
		t.Fatalf("unexpected upstream error: %v", err)
	}
	if atomic.LoadInt32(&requests) != 0 {
		t.Fatalf("requests = %d, want 0", requests)
	}
}
