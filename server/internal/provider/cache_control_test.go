package provider_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func TestCacheBreakpointGate(t *testing.T) {
	t.Parallel()
	const claude = "anthropic/claude-sonnet-5.6"
	extra := func(key string) map[string]any {
		return map[string]any{"extra_params": map[string]any{key: map[string]any{"type": "ephemeral"}}}
	}
	for _, tc := range []struct {
		name     string
		protocol string
		model    string
		mode     string
		options  map[string]any
		want     string
	}{
		{"openrouter claude", "openrouter", claude, "auto", nil, "5m"},
		{"openrouter claude alias", "openrouter", "~anthropic/claude-sonnet-latest", "auto", nil, "5m"},
		{"nanogpt claude", "nanogpt", claude, "auto", nil, "5m"},
		{"nanogpt bare claude", "nanogpt", "claude-sonnet-5.6", "auto", nil, "5m"},
		{"anthropic", "anthropic", "claude-opus-5-6", "auto", nil, "5m"},
		{"anthropic off", "anthropic", "claude-opus-5-6", "off", nil, ""},
		{"anthropic user cache_control", "anthropic", "claude-opus-5-6", "auto", extra("cache_control"), ""},
		{"nanogpt claude forced", "nanogpt", claude, "on", nil, "5m"},
		{"nanogpt subscription model forced", "nanogpt", "deepseek/deepseek-v4-pro", "on", nil, ""},
		{"openrouter other model", "openrouter", "deepseek/deepseek-chat", "auto", nil, ""},
		{"openrouter claude in another vendor's name", "openrouter", "someone/claude-distill", "auto", nil, ""},
		{"openai claude", "openai", "claude-sonnet-5-6", "auto", nil, ""},
		{"openai claude forced", "openai", "claude-sonnet-5-6", "on", nil, "5m"},
		{"openrouter claude off", "openrouter", claude, "off", nil, ""},
		{"no policy", "openrouter", claude, "", nil, ""},
		{"koboldcpp forced", "koboldcpp", "claude", "on", nil, ""},
		{"user cache_control", "openrouter", claude, "auto", extra("cache_control"), ""},
		{"user promptCaching", "nanogpt", claude, "auto", extra("promptCaching"), ""},
		{"user cache_control forced", "openrouter", claude, "on", extra("cache_control"), "5m"},
	} {
		got := provider.CacheBreakpointTTL(provider.ConnectionSnapshot{
			Protocol: tc.protocol, Model: tc.model, Options: tc.options,
		}, scroll.BreakpointPolicy{Mode: tc.mode, TTL: "5m"})
		if got != tc.want {
			t.Errorf("%s: ttl = %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestOpenChatCacheBreakpointsExactRequestJSON(t *testing.T) {
	t.Parallel()
	const plain = `[{"role":"system","content":"rules\n\nstate"},{"role":"user","content":"hi"}]`
	const marked = `[{"role":"system","content":[{"type":"text","text":"rules","cache_control":{"type":"ephemeral","ttl":"1h"}},` +
		`{"type":"text","text":"\n\nstate"}]},{"role":"user","content":"hi"}]`
	for _, tc := range []struct {
		name, protocol, model, messages string
	}{
		{"openrouter claude", "openrouter", "anthropic/claude-sonnet-5.6", marked},
		{"openrouter other model", "openrouter", "deepseek/deepseek-chat", plain},
		{"openai claude", "openai", "claude-sonnet-5-6", plain},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			ctx := context.Background()
			var body string
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				body = string(raw)
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
			}))
			t.Cleanup(srv.Close)
			apiInput := validAPIInput()
			apiInput.Protocol = tc.protocol
			apiInput.BaseURL = srv.URL
			apiRow, err := env.m.CreateAPI(ctx, apiInput)
			if err != nil {
				t.Fatalf("CreateAPI: %v", err)
			}
			input := validConnectionInput(apiRow.ID)
			input.Model = tc.model
			input.Tokenizer = "rune"
			input.Options = nil
			input.ProviderConfig = nil
			conn, err := env.m.CreateConnection(ctx, input)
			if err != nil {
				t.Fatalf("CreateConnection: %v", err)
			}
			stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
				ConnectionID: conn.ID,
				Messages: []api.Message{
					{Role: "system", Content: "rules\n\nstate", CacheBreaks: []int{5}},
					{Role: "user", Content: "hi"},
				},
				Breakpoints: scroll.BreakpointPolicy{Mode: "auto", TTL: "1h"},
			})
			if err != nil {
				t.Fatalf("OpenChat: %v", err)
			}
			_ = stream.Close()
			if want := `{"messages":` + tc.messages + `,"model":"` + tc.model + `","stream":false}`; body != want {
				t.Fatalf("body\n got %s\nwant %s", body, want)
			}
		})
	}
}
