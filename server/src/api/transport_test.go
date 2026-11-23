package api_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
)

// provider is a fake OpenAI-compatible endpoint.
func provider(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return srv
}

func rc(base string) api.ResolvedConnection {
	return api.ResolvedConnection{
		Type: "chat", Model: "test-model", Connection: base,
		AuthScheme: "bearer",
	}
}

// TestProviderSelectionBody pins the aggregate-router provider object:
// sticky hard-pins (only + no fallback), non-sticky sends a soft order, and
// direct providers never receive the field.
func TestProviderSelectionBody(t *testing.T) {
	t.Parallel()
	msgs := []api.Message{{Role: "user", Content: "hi"}}
	opts := api.ChatOptions{}

	sticky := api.ResolvedConnection{
		API: api.ProviderNanoGPT, Model: "m",
		UpstreamProvider: "novita", ProviderSticky: true,
	}
	body := api.BuildBody(sticky, msgs, opts)
	sel, ok := body["provider"].(map[string]any)
	if !ok || sel["allow_fallbacks"] != false {
		t.Fatalf("sticky provider = %v", body["provider"])
	}
	if only, _ := sel["only"].([]string); len(only) != 1 || only[0] != "novita" {
		t.Fatalf("sticky only = %v", sel["only"])
	}

	soft := sticky
	soft.ProviderSticky = false
	body = api.BuildBody(soft, msgs, opts)
	sel, ok = body["provider"].(map[string]any)
	if !ok || sel["allow_fallbacks"] != true {
		t.Fatalf("soft provider = %v", body["provider"])
	}
	if order, _ := sel["order"].([]string); len(order) != 1 || order[0] != "novita" {
		t.Fatalf("soft order = %v", sel["order"])
	}

	// Blank selector = auto routing: no provider object.
	body = api.BuildBody(api.ResolvedConnection{API: api.ProviderNanoGPT, Model: "m"}, msgs, opts)
	if _, ok := body["provider"]; ok {
		t.Fatalf("auto routing sent provider = %v", body["provider"])
	}
	// A direct provider ignores the aggregate-only selector.
	body = api.BuildBody(api.ResolvedConnection{
		API: api.ProviderOpenAI, Model: "m", UpstreamProvider: "novita",
	}, msgs, opts)
	if _, ok := body["provider"]; ok {
		t.Fatalf("direct provider sent provider = %v", body["provider"])
	}

	// A generic openai row whose URL matches an aggregate preset inherits it
	// and therefore still sends the selector.
	inherited := sticky
	inherited.API = api.ProviderOpenAI
	inherited.EffectiveProvider = api.ProviderNanoGPT
	body = api.BuildBody(inherited, msgs, opts)
	if sel, ok := body["provider"].(map[string]any); !ok || sel["allow_fallbacks"] != false {
		t.Fatalf("effective aggregate provider = %v", body["provider"])
	}

	// Manual request JSON wins over the injected provider object.
	override := sticky
	override.ProviderSticky = false
	body = api.BuildBody(override, msgs, api.ChatOptions{
		RequestJSON: json.RawMessage(`{"provider":{"only":["other"],"allow_fallbacks":false}}`),
	})
	if sel, ok := body["provider"].(map[string]any); !ok {
		t.Fatalf("request_json provider = %v", body["provider"])
	} else if only, _ := sel["only"].([]any); len(only) != 1 || only[0] != "other" {
		t.Fatalf("request_json did not win: %v", sel)
	}
}

// TestStreaming pins SSE parsing and delta callbacks.
func TestStreaming(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method = %s", r.Method)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer sk-1" {
			t.Errorf("auth = %q", got)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Fatalf("decode body: %v", err)
		}
		if body["stream"] != true || body["model"] != "test-model" {
			t.Errorf("body = %v", body)
		}
		if opts, _ := body["stream_options"].(map[string]any); opts["include_usage"] != true {
			t.Errorf("stream_options = %v", body["stream_options"])
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	})

	var chunks []string
	full, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "sk-1",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: true}, func(d api.Delta) error {
			chunks = append(chunks, d.Text)
			return nil
		})
	if err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if full != "Hello" || len(chunks) != 2 {
		t.Fatalf("full=%q chunks=%v", full, chunks)
	}
}

// TestStreamingReasoning pins reasoning deltas: they stream separately and
// never leak into the visible text.
func TestStreamingReasoning(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"think \"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning\":\"more\"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Answer\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	})

	var text, reasoning strings.Builder
	full, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: true}, func(d api.Delta) error {
			text.WriteString(d.Text)
			reasoning.WriteString(d.Reasoning)
			return nil
		})
	if err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if full != "Answer" || text.String() != "Answer" {
		t.Fatalf("full=%q text=%q", full, text.String())
	}
	if reasoning.String() != "think more" {
		t.Fatalf("reasoning = %q", reasoning.String())
	}
}

// TestNonStreamingReasoning pins the message-level reasoning field.
func TestNonStreamingReasoning(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"reasoning_content":"why","content":"done"}}]}`)
	})

	var reasoning string
	full, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: false}, func(d api.Delta) error {
			reasoning += d.Reasoning
			return nil
		})
	if err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if full != "done" || reasoning != "why" {
		t.Fatalf("full=%q reasoning=%q", full, reasoning)
	}
}

// TestNonStreaming pins the single-response path.
func TestNonStreaming(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"Hello there"}}]}`)
	})
	var got string
	full, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: false}, func(d api.Delta) error {
			got += d.Text
			return nil
		})
	if err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if full != "Hello there" || got != "Hello there" {
		t.Fatalf("full=%q got=%q", full, got)
	}
}

// TestAuthSchemes pins bearer / x-api-key / none.
func TestAuthSchemes(t *testing.T) {
	t.Parallel()
	cases := []struct {
		scheme string
		secret string
		header string
		want   string
	}{
		{"bearer", "sk-1", "Authorization", "Bearer sk-1"},
		{"", "sk-2", "Authorization", "Bearer sk-2"},
		{"x-api-key", "sk-3", "X-Api-Key", "sk-3"},
		{"none", "sk-4", "Authorization", ""},
	}
	for _, tc := range cases {
		var seen string
		srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
			seen = r.Header.Get(tc.header)
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"choices":[{"message":{"role":"assistant","content":"ok"}}]}`)
		})
		rconn := rc(srv.URL)
		rconn.AuthScheme = tc.scheme
		if _, err := api.NewClient().Stream(context.Background(), rconn, tc.secret,
			[]api.Message{{Role: "user", Content: "x"}},
			api.ChatOptions{Stream: false}, func(api.Delta) error { return nil }); err != nil {
			t.Fatalf("scheme %q: %v", tc.scheme, err)
		}
		if seen != tc.want {
			t.Errorf("scheme %q header = %q, want %q", tc.scheme, seen, tc.want)
		}
	}
}

// TestProviderError pins non-2xx reporting.
func TestProviderError(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		io.WriteString(w, `{"error":"bad key"}`)
	})
	_, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "sk",
		[]api.Message{{Role: "user", Content: "x"}},
		api.ChatOptions{Stream: true}, func(api.Delta) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("err = %v, want status 401", err)
	}
}

// TestCancellation pins ctx propagation.
func TestCancellation(t *testing.T) {
	t.Parallel()
	block := make(chan struct{})
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n")
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		select {
		case <-block:
		case <-r.Context().Done():
		}
	})
	t.Cleanup(func() { close(block) })

	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, err := api.NewClient().Stream(ctx, rc(srv.URL), "",
		[]api.Message{{Role: "user", Content: "x"}},
		api.ChatOptions{Stream: true}, func(api.Delta) error { return nil })
	if err == nil {
		t.Fatal("expected cancellation error")
	}
}

// TestStreamingUsage pins the final usage frame (empty choices) and OpenAI
// cache-detail normalization.
func TestStreamingUsage(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n")
		io.WriteString(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":3,\"total_tokens\":14,\"prompt_tokens_details\":{\"cached_tokens\":8}}}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	})
	var usage *api.Usage
	_, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: true}, func(d api.Delta) error {
			if d.Usage != nil {
				usage = d.Usage
			}
			return nil
		})
	if err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if usage == nil {
		t.Fatal("no usage captured")
	}
	if usage.PromptTokens != 11 || usage.CompletionTokens != 3 || usage.TotalTokens != 14 {
		t.Fatalf("usage = %+v", usage)
	}
	if usage.CacheReadTokens != 8 {
		t.Fatalf("cache read = %d, want 8", usage.CacheReadTokens)
	}
}

// TestNonStreamingUsageAliases pins Anthropic/DeepSeek input/output and cache
// aliases on the non-streaming path.
func TestNonStreamingUsageAliases(t *testing.T) {
	t.Parallel()
	srv := provider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}],"usage":{"input_tokens":9,"output_tokens":4,"cache_read_input_tokens":7,"cache_creation_input_tokens":2}}`)
	})
	var usage *api.Usage
	_, err := api.NewClient().Stream(context.Background(), rc(srv.URL), "",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: false}, func(d api.Delta) error {
			if d.Usage != nil {
				usage = d.Usage
			}
			return nil
		})
	if err != nil {
		t.Fatalf("Stream: %v", err)
	}
	if usage == nil {
		t.Fatal("no usage captured")
	}
	if usage.PromptTokens != 9 || usage.CompletionTokens != 4 || usage.TotalTokens != 13 {
		t.Fatalf("usage = %+v", usage)
	}
	if usage.CacheReadTokens != 7 || usage.CacheCreationTokens != 2 {
		t.Fatalf("cache = read %d created %d", usage.CacheReadTokens, usage.CacheCreationTokens)
	}
}
