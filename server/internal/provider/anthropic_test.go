package provider_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

func TestAnthropicChat(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var headers http.Header
	var path string
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers, path, body = r.Header, r.URL.Path, nil
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m\",\"usage\":{\"input_tokens\":2,\"cache_read_input_tokens\":8}}}\n\n"+
			"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello\"}}\n\n"+
			"event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":3}}\n\n"+
			"event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
	}))
	t.Cleanup(srv.Close)
	if _, err := env.sec.Set(ctx, "claude", "sk-test", ""); err != nil {
		t.Fatal(err)
	}
	input := validAPIInput()
	input.Protocol, input.BaseURL, input.SecretName, input.AuthMode = api.ProtocolAnthropic, srv.URL+"/v1", "claude", "x-api-key"
	row, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	connInput := validConnectionInput(row.ID)
	connInput.Model = "claude-opus-4-6"
	connInput.Options = json.RawMessage(`{"temperature":0.5,"seed":4}`)
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID, Stream: true, PromptCacheKey: "key",
		Messages:    []api.Message{{Role: "system", Content: "rules", CacheBreaks: []int{5}}, {Role: "user", Content: "hi"}},
		Breakpoints: scroll.BreakpointPolicy{Mode: "auto", TTL: "5m"},
	})
	if err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := stream.Next(ctx); errors.Is(err, io.EOF) {
			break
		} else if err != nil {
			t.Fatal(err)
		}
	}
	_ = stream.Close()
	if stream.FinalText != "Hello" || stream.FinishReason != "stop" || stream.Usage.CacheReadTokens != 8 || stream.Usage.PromptTokens != 10 {
		t.Fatalf("stream = %+v usage %+v", stream, stream.Usage)
	}
	if path != "/v1/messages" || headers.Get("X-Api-Key") != "sk-test" || headers.Get("Authorization") != "" || headers.Get("Anthropic-Version") == "" {
		t.Errorf("path %q headers %v", path, headers)
	}
	raw, _ := json.Marshal(body)
	const want = `{"max_tokens":64000,"messages":[{"content":[{"text":"hi","type":"text"}],"role":"user"}],"model":"claude-opus-4-6","stream":true,` +
		`"system":[{"cache_control":{"type":"ephemeral"},"text":"rules","type":"text"}],"temperature":0.5}`
	if string(raw) != want {
		t.Errorf("body\n got %s\nwant %s", raw, want)
	}

	connInput.Name, connInput.Type = "pictures", "image"
	if _, err := env.m.CreateConnection(ctx, connInput); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("an image connection was taken: %v", err)
	}
}
