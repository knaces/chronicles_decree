package provider_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

func storeSignIn(t *testing.T, env *testEnv, name string) {
	t.Helper()
	record, _ := json.Marshal(map[string]any{
		"email": "someone@example.test", "client_id": "c", "access_token": "access", "refresh_token": "refresh",
		"scopes": []string{"chatgpt.tokens.use.direct"}, "expires_at": env.clock.Now().Unix() + 3600,
	})
	if _, err := env.sec.Set(context.Background(), name, string(record), ""); err != nil {
		t.Fatal(err)
	}
}

func TestChatGPTPlanChat(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var auth, path, session string
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, path, session = r.Header.Get("Authorization"), r.URL.Path, r.Header.Get("session_id")
		body = nil
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Hello\"}\n\n"+
			"data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r\"}}\n\n")
	}))
	t.Cleanup(srv.Close)
	env.m.ChatGPT.Endpoints.API = srv.URL
	storeSignIn(t, env, "chatgpt:one")

	input := validAPIInput()
	input.Protocol, input.SecretName, input.AuthMode = api.ProtocolChatGPT, "chatgpt:one", "x-api-key"
	row, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	if row.BaseURL != srv.URL || row.AuthMode != "bearer" {
		t.Fatalf("the address and sign-in way are not fixed: %+v", row)
	}
	connInput := validConnectionInput(row.ID)
	connInput.Options = json.RawMessage(`{"temperature":0.5,"max_tokens":64,"reasoning_effort":"low"}`)
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID, Messages: []api.Message{{Role: "user", Content: "hi"}}, PreviousResponseID: "prev", PromptCacheKey: "key",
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
	if stream.FinalText != "Hello" || auth != "Bearer access" || path != "/responses" {
		t.Fatalf("text %q auth %q path %q", stream.FinalText, auth, path)
	}
	for _, refused := range []string{"temperature", "max_tokens", "max_output_tokens", "previous_response_id", "messages"} {
		if _, there := body[refused]; there {
			t.Errorf("%s was sent: %v", refused, body)
		}
	}
	if body["store"] != false || body["stream"] != true || body["prompt_cache_key"] != "key" {
		t.Errorf("body = %v", body)
	}

	if session != "key" {
		t.Errorf("the cache key's header = %q", session)
	}
	// A call beside the story has no key, and must not share the story's.
	if _, err := env.m.OpenChatOnce(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID, Messages: []api.Message{{Role: "user", Content: "hi"}}, Tag: provider.CallTag{ChatID: "chat"},
	}); err != nil {
		t.Fatal(err)
	}
	if session != "" || body["prompt_cache_key"] != nil {
		t.Errorf("a call without a key sent %q, %v", session, body["prompt_cache_key"])
	}

	connInput.Name, connInput.Type = "pictures", "image"
	if _, err := env.m.CreateConnection(ctx, connInput); !apperr.Is(err, apperr.CodeValidation) {
		t.Errorf("an image connection was taken: %v", err)
	}
}

// A sign-in holds more than a key, so no other service may ever get it.
func TestChatGPTSignInStaysWithChatGPT(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	storeSignIn(t, env, "chatgpt:one")
	input := validAPIInput()
	input.SecretName = "chatgpt:one"
	if _, err := env.m.CreateAPI(context.Background(), input); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("another API took the sign-in: %v", err)
	}
	if _, err := env.sec.Set(context.Background(), "key", "sk-test", ""); err != nil {
		t.Fatal(err)
	}
	input.Protocol, input.SecretName = api.ProtocolChatGPT, "key"
	if _, err := env.m.CreateAPI(context.Background(), input); !apperr.Is(err, apperr.CodeValidation) || strings.Contains(err.Error(), "sk-test") {
		t.Fatalf("the plan took a key: %v", err)
	}
}
