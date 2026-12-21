package provider_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

// streamBody is one minimal SSE body the fake upstream returns for streaming
// chat calls.
const streamBody = "data: {\"id\":\"resp-override-1\",\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n" +
	"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":3}}\n\n" +
	"data: [DONE]\n\n"

func TestOpenChatPerCallMaxTokensOverrideWinsOverExtraParams(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, streamBody)
	}))
	t.Cleanup(srv.Close)
	conn := newOpenChatConnection(t, env, ctx, srv.URL,
		`{"max_tokens":64,"extra_params":{"max_tokens":99}}`, "")

	cap := 1
	stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID,
		Messages:     []api.Message{{Role: "user", Content: "hi"}},
		Stream:       true,
		Overrides:    &provider.ChatOptionOverrides{MaxTokens: &cap},
	})
	if err != nil {
		t.Fatalf("OpenChat: %v", err)
	}
	for {
		if _, err := stream.Next(ctx); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			t.Fatalf("Next: %v", err)
		}
	}
	if err := stream.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if gotBody["max_tokens"] != float64(1) {
		t.Fatalf("body max_tokens = %v, want 1", gotBody["max_tokens"])
	}
	stored, err := env.m.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("GetConnection: %v", err)
	}
	raw, err := json.Marshal(stored.Options)
	if err != nil {
		t.Fatalf("marshal stored options: %v", err)
	}
	options := string(raw)
	if !strings.Contains(options, `"max_tokens":64`) {
		t.Fatalf("stored max_tokens mutated: %s", options)
	}
	if !strings.Contains(options, `"max_tokens":99`) {
		t.Fatalf("stored extra_params mutated: %s", options)
	}
}

func TestOpenChatWithoutOverrideKeepsStoredOptions(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, streamBody)
	}))
	t.Cleanup(srv.Close)
	conn := newOpenChatConnection(t, env, ctx, srv.URL,
		`{"max_tokens":64,"extra_params":{"max_tokens":99}}`, "")

	stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID,
		Messages:     []api.Message{{Role: "user", Content: "hi"}},
		Stream:       true,
	})
	if err != nil {
		t.Fatalf("OpenChat: %v", err)
	}
	for {
		if _, err := stream.Next(ctx); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			t.Fatalf("Next: %v", err)
		}
	}
	if err := stream.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if gotBody["max_tokens"] != float64(99) {
		t.Fatalf("body max_tokens = %v, want stored extra_params value 99", gotBody["max_tokens"])
	}
}

func TestOpenChatInvalidOverrideRejected(t *testing.T) {
	t.Parallel()
	for _, value := range []int{0, -1} {
		env := newTestEnv(t, nil)
		ctx := context.Background()
		var requests int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&requests, 1)
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, streamBody)
		}))
		t.Cleanup(srv.Close)
		conn := newOpenChatConnection(t, env, ctx, srv.URL, `{"max_tokens":64}`, "")

		cap := value
		_, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
			ConnectionID: conn.ID,
			Messages:     []api.Message{{Role: "user", Content: "hi"}},
			Stream:       true,
			Overrides:    &provider.ChatOptionOverrides{MaxTokens: &cap},
		})
		if err == nil || !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("override %d err = %v, want validation", value, err)
		}
		if atomic.LoadInt32(&requests) != 0 {
			t.Fatalf("override %d sent %d requests, want 0", value, requests)
		}
	}
}

func TestOpenChatOnceReturnsUsageAndResponseID(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var gotBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"resp-once-1","choices":[{"message":{"role":"assistant","content":"ok"}}],`+
			`"usage":{"prompt_tokens":12,"completion_tokens":1,"total_tokens":13,"prompt_tokens_details":{"cached_tokens":7}}}`)
	}))
	t.Cleanup(srv.Close)
	conn := newOpenChatConnection(t, env, ctx, srv.URL, `{"max_tokens":64}`, "")

	cap := 1
	result, err := env.m.OpenChatOnce(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID,
		Messages:     []api.Message{{Role: "user", Content: "hi"}},
		Overrides:    &provider.ChatOptionOverrides{MaxTokens: &cap},
	})
	if err != nil {
		t.Fatalf("OpenChatOnce: %v", err)
	}
	if result.ResponseID != "resp-once-1" {
		t.Fatalf("response id = %q", result.ResponseID)
	}
	if result.Usage.PromptTokens != 12 || result.Usage.CompletionTokens != 1 || result.Usage.TotalTokens != 13 {
		t.Fatalf("usage = %+v", result.Usage)
	}
	if result.Usage.CacheReadTokens != 7 {
		t.Fatalf("cache read tokens = %d, want 7", result.Usage.CacheReadTokens)
	}
	if gotBody["stream"] != false {
		t.Fatalf("body stream = %v, want false", gotBody["stream"])
	}
	if gotBody["max_tokens"] != float64(1) {
		t.Fatalf("body max_tokens = %v, want 1", gotBody["max_tokens"])
	}
}

func TestOpenChatOnceDoesNotRetry(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var requests int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, `{"error":{"message":"boom","type":"server_error"}}`)
	}))
	t.Cleanup(srv.Close)
	conn := newOpenChatConnection(t, env, ctx, srv.URL, `{"max_tokens":64}`, "")

	if _, err := env.m.OpenChatOnce(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID,
		Messages:     []api.Message{{Role: "user", Content: "hi"}},
	}); err == nil {
		t.Fatal("OpenChatOnce err = nil, want upstream error")
	}
	if atomic.LoadInt32(&requests) != 1 {
		t.Fatalf("requests = %d, want 1 (no retry)", requests)
	}
}
