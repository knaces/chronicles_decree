package api_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
)

func newProvider(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return srv
}

func apiEndpoint(base string) api.Endpoint {
	return api.Endpoint{Mode: "api", BaseURL: base}
}

func protocolByName(t *testing.T, name string) api.Protocol {
	t.Helper()
	p, ok := api.DefaultRegistry().Get(name)
	if !ok {
		t.Fatalf("default registry missing protocol %q", name)
	}
	return p
}

func TestRegistryClosedAndDefaults(t *testing.T) {
	t.Parallel()
	reg := api.DefaultRegistry()
	want := []string{api.ProtocolOpenAI, api.ProtocolOpenRouter, api.ProtocolNanoGPT, api.ProtocolKoboldCpp}
	for _, name := range want {
		if _, ok := reg.Get(name); !ok {
			t.Fatalf("missing protocol %q", name)
		}
	}
	if _, ok := reg.Get("bogus"); ok {
		t.Fatal("unknown protocol resolved")
	}
	if _, ok := reg.Get(" OPENAI "); !ok {
		t.Fatal("case-insensitive lookup failed")
	}
	if err := reg.Register(protocolByName(t, api.ProtocolOpenAI)); err == nil {
		t.Fatal("duplicate registration accepted")
	}
	empty := api.NewRegistry()
	if err := empty.Register(nil); err == nil {
		t.Fatal("nil protocol accepted")
	}
}

func TestBodyMergePrecedence(t *testing.T) {
	t.Parallel()
	var got map[string]any
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		got = nil
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	client := api.NewClient(api.Options{})
	req := &api.Request{
		Model:    "base-model",
		Messages: []api.Message{{Role: "user", Content: "hi"}},
		Typed: map[string]any{
			"temperature": 0.1,
			"top_p":       0.2,
		},
		Params: map[string]any{
			"temperature": 0.3,
			"max_tokens":  99,
		},
		ProviderRouting: map[string]any{
			"allow":  []string{"novita"},
			"sticky": true,
		},
		RawRequest: json.RawMessage(`{"temperature":0.9,"model":"raw-model"}`),
	}
	if _, err := client.Chat(context.Background(), protocolByName(t, api.ProtocolOpenRouter),
		apiEndpoint(srv.URL+"/api/v1"), api.Auth{Mode: "bearer", Value: "sk"}, nil, req, nil); err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if got["temperature"] != 0.9 {
		t.Fatalf("raw request did not win temperature: %v", got["temperature"])
	}
	if got["top_p"] != 0.2 {
		t.Fatalf("typed top_p lost: %v", got["top_p"])
	}
	if got["max_tokens"] != float64(99) {
		t.Fatalf("params max_tokens lost: %v", got["max_tokens"])
	}
	if got["model"] != "raw-model" {
		t.Fatalf("raw model did not win: %v", got["model"])
	}
	provider, ok := got["provider"].(map[string]any)
	if !ok {
		t.Fatalf("routing object missing: %v", got["provider"])
	}
	if only, _ := provider["only"].([]any); len(only) != 1 || only[0] != "novita" {
		t.Fatalf("routing allow not mapped to only: %v", provider)
	}
	if _, exists := provider["allow_fallbacks"]; exists {
		t.Fatalf("sticky changed the fallbacks: %v", provider)
	}

	// Direct openai protocol ignores aggregate routing, and params override
	// typed when raw is absent.
	req2 := &api.Request{
		Model:           "m",
		Messages:        []api.Message{{Role: "user", Content: "hi"}},
		Typed:           map[string]any{"temperature": 0.1},
		Params:          map[string]any{"temperature": 0.4},
		ProviderRouting: map[string]any{"allow": []string{"x"}},
	}
	if _, err := client.Chat(context.Background(), protocolByName(t, api.ProtocolOpenAI),
		apiEndpoint(srv.URL), api.Auth{}, nil, req2, nil); err != nil {
		t.Fatalf("Chat direct: %v", err)
	}
	if _, exists := got["provider"]; exists {
		t.Fatalf("direct protocol received provider routing: %v", got["provider"])
	}
	if got["temperature"] != 0.4 {
		t.Fatalf("params should override typed: %v", got["temperature"])
	}
}

func TestAuthAndHeaders(t *testing.T) {
	t.Parallel()
	seen := map[string]string{}
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		seen = map[string]string{
			"authorization": r.Header.Get("Authorization"),
			"x-api-key":     r.Header.Get("X-Api-Key"),
			"x-extra":       r.Header.Get("X-Extra"),
			"x-custom":      r.Header.Get("X-Custom-Auth"),
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "x"}}}
	headers := map[string]string{"X-Extra": "yes"}

	cases := []struct {
		name   string
		auth   api.Auth
		header string
		want   string
	}{
		{"bearer", api.Auth{Mode: "bearer", Value: "sk-1"}, "authorization", "Bearer sk-1"},
		{"x-api-key", api.Auth{Mode: "x-api-key", Value: "sk-2"}, "x-api-key", "sk-2"},
		{"header", api.Auth{Mode: "header", Header: "X-Custom-Auth", Value: "sk-3"}, "x-custom", "sk-3"},
	}
	for _, tc := range cases {
		seen = map[string]string{}
		if _, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), tc.auth, headers, req, nil); err != nil {
			t.Fatalf("%s chat: %v", tc.name, err)
		}
		if seen[tc.header] != tc.want {
			t.Errorf("%s header = %q, want %q", tc.name, seen[tc.header], tc.want)
		}
		if seen["x-extra"] != "yes" {
			t.Errorf("%s extra header missing", tc.name)
		}
	}

	for _, bad := range []map[string]string{
		{"Host": "evil.example"},
		{"Content-Length": "1"},
		{"Connection": "keep-alive"},
		{"X-Bad": "a\r\nb"},
		{"Bad Header": "x"},
	} {
		if _, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, bad, req, nil); err == nil {
			t.Errorf("forbidden/invalid headers %v accepted", bad)
		}
	}
	if _, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL),
		api.Auth{Mode: "header", Header: "Host", Value: "x"}, nil, req, nil); err == nil {
		t.Fatal("forbidden auth header accepted")
	}
}

func TestStreamingTolerantSSE(t *testing.T) {
	t.Parallel()
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, ": keepalive\n\n")
		_, _ = io.WriteString(w, "event: message\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[\ndata: {\"delta\":{\"reasoning_content\":\"think\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"reasoning\":\" more\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"thinking\":\"!\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[],\"usage\":{\"input_tokens\":9,\"output_tokens\":4,\"cache_read_input_tokens\":7,\"cache_creation_input_tokens\":2}}\n\n")
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	})
	client := api.NewClient(api.Options{})
	var text, reasoning strings.Builder
	var usage *api.Usage
	var sawDone, sawError bool
	req := &api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}
	full, err := client.Chat(context.Background(), protocolByName(t, api.ProtocolOpenAI),
		apiEndpoint(srv.URL), api.Auth{}, nil, req, func(ev api.StreamEvent) error {
			switch ev.Kind {
			case "text":
				text.WriteString(ev.Text)
			case "reasoning":
				reasoning.WriteString(ev.Text)
			case "usage":
				if u, ok := ev.Usage.(*api.Usage); ok {
					usage = u
				}
			case "done":
				sawDone = true
			case "error":
				sawError = true
			}
			return nil
		})
	if err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if full != "Hello" || text.String() != "Hello" {
		t.Fatalf("full=%q text=%q", full, text.String())
	}
	if reasoning.String() != "think more!" {
		t.Fatalf("reasoning = %q", reasoning.String())
	}
	if usage == nil || usage.PromptTokens != 18 || usage.CompletionTokens != 4 || usage.TotalTokens != 22 ||
		usage.CacheReadTokens != 7 || usage.CacheCreationTokens != 2 {
		t.Fatalf("usage = %+v", usage)
	}
	if !sawDone || sawError {
		t.Fatalf("done=%v error=%v", sawDone, sawError)
	}
}

func TestStreamingErrors(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}

	t.Run("non-sse 200", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, `<html><body>{"error":{"message":"no credits left"}}</body></html>`)
		})
		_, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v, want *UpstreamError", err)
		}
		if ue.Type != "non_sse" || !strings.Contains(err.Error(), "non-SSE") || strings.Contains(err.Error(), "no credits left") {
			t.Fatalf("err = %v (%+v)", err, ue)
		}
	})

	t.Run("in-band error", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: {\"error\":{\"code\":502,\"message\":\"upstream exploded\",\"type\":\"bad_gateway\"}}\n\n")
		})
		var sawError bool
		full, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req, func(ev api.StreamEvent) error {
			if ev.Kind == "error" && ev.Err != nil {
				sawError = true
			}
			return nil
		})
		var ue *api.UpstreamError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v, want *UpstreamError", err)
		}
		if full != "partial" || !sawError {
			t.Fatalf("full=%q sawError=%v", full, sawError)
		}
		if ue.Code != "502" || ue.Type != "bad_gateway" || strings.Contains(err.Error(), "upstream exploded") {
			t.Fatalf("ue = %+v err=%v", ue, err)
		}
	})

	t.Run("invalid frame", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {not json}\n\n")
		})
		_, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "parse" {
			t.Fatalf("err = %v, want parse UpstreamError", err)
		}
	})

	t.Run("cancel and deadline", func(t *testing.T) {
		canceled, cancel := context.WithCancel(context.Background())
		cancel()
		_, err := client.Chat(canceled, p, apiEndpoint("http://127.0.0.1:1"), api.Auth{}, nil, req, nil)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled err = %v", err)
		}
		deadline, cancelDeadline := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		defer cancelDeadline()
		_, err = client.Chat(deadline, p, apiEndpoint("http://127.0.0.1:1"), api.Auth{}, nil, req, nil)
		if !errors.As(err, &ue) || !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("deadline err = %v", err)
		}
	})
}

func TestNonStreamingAndHTTPErrors(t *testing.T) {
	t.Parallel()
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/err") {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"message":"bad key","type":"auth_error","code":"invalid_api_key"}}`)
			return
		}
		switch r.URL.Path {
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"done","reasoning_content":"why"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}`)
		}
	})
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	var reasoning string
	full, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil,
		&api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}},
		func(ev api.StreamEvent) error {
			if ev.Kind == "reasoning" {
				reasoning += ev.Text
			}
			return nil
		})
	if err != nil || full != "done" || reasoning != "why" {
		t.Fatalf("full=%q reasoning=%q err=%v", full, reasoning, err)
	}
	_, err = client.Chat(context.Background(), p, apiEndpoint(srv.URL+"/err"), api.Auth{}, nil,
		&api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}, nil)
	var ue *api.UpstreamError
	if !errors.As(err, &ue) {
		t.Fatalf("err = %v, want UpstreamError", err)
	}
	if ue.Status != http.StatusUnauthorized || ue.Message != "Unauthorized" || ue.Code != "invalid_api_key" || ue.Type != "auth_error" {
		t.Fatalf("ue = %+v", ue)
	}
	if strings.Contains(err.Error(), "bad key") {
		t.Fatalf("upstream body text leaked into error: %v", err)
	}
	if !strings.Contains(err.Error(), "401") {
		t.Fatalf("err = %v, want status", err)
	}
}

func TestListModelsAndHealth(t *testing.T) {
	t.Parallel()
	var seenAuth string
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		seenAuth = r.Header.Get("Authorization")
		switch {
		case strings.HasPrefix(r.URL.Path, "/bare/models"):
			_, _ = io.WriteString(w, `[{"id":"beta"}]`)
		case strings.HasPrefix(r.URL.Path, "/bad/models"):
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":"bad key"}`)
		case strings.HasPrefix(r.URL.Path, "/models"):
			_, _ = io.WriteString(w, `{"data":[
				{"id":"zeta"},
				{"id":"alpha","owned_by":"acme","context_length":128000,"max_output_tokens":"16384","pricing":{"prompt":"0.0000025","completion":0.00001},"capabilities":{"vision":true,"reasoning":true},"architecture":{"output_modalities":["text"]}},
				{"id":""}
			]}`)
		default:
			http.NotFound(w, r)
		}
	})
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)

	models, err := client.ListModels(context.Background(), p, apiEndpoint(srv.URL), api.Auth{Mode: "bearer", Value: "sk-1"}, nil)
	if err != nil {
		t.Fatalf("ListModels: %v", err)
	}
	if len(models) != 2 || models[0].ID != "alpha" || models[1].ID != "zeta" {
		t.Fatalf("models = %+v", models)
	}
	if model := models[0]; model.ContextWindow != 128000 || model.MaxOutputTokens != 16384 ||
		!model.SupportsVision || !model.SupportsReasoning || model.Mode != "chat" ||
		model.MetadataSource != "provider" || model.InputCostPerMillion <= 0 || model.OutputCostPerMillion <= 0 {
		t.Fatalf("alpha metadata = %+v", model)
	}
	if seenAuth != "Bearer sk-1" {
		t.Fatalf("auth = %q", seenAuth)
	}
	bare, err := client.ListModels(context.Background(), p, apiEndpoint(srv.URL+"/bare"), api.Auth{Mode: "x-api-key", Value: "x"}, nil)
	if err != nil || len(bare) != 1 || bare[0].ID != "beta" {
		t.Fatalf("bare = %+v err=%v", bare, err)
	}
	_, err = client.ListModels(context.Background(), p, apiEndpoint(srv.URL+"/bad"), api.Auth{Mode: "bearer", Value: "no"}, nil)
	if err == nil || !strings.Contains(err.Error(), "401") || strings.Contains(err.Error(), "bad key") {
		t.Fatalf("bad models err = %v", err)
	}

	health := client.CheckHealth(context.Background(), p, apiEndpoint(srv.URL), api.Auth{Mode: "bearer", Value: "good"}, nil)
	if !health.OK || !health.Reachable || health.Models != 2 {
		t.Fatalf("healthy = %+v", health)
	}
	authHealth := client.CheckHealth(context.Background(), p, apiEndpoint(srv.URL+"/bad"), api.Auth{Mode: "bearer", Value: "bad"}, nil)
	if authHealth.OK || !authHealth.Reachable || !strings.Contains(authHealth.Error, "401") {
		t.Fatalf("auth health = %+v", authHealth)
	}
	dead := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	deadURL := dead.URL
	dead.Close()
	down := client.CheckHealth(context.Background(), p, apiEndpoint(deadURL), api.Auth{}, nil)
	if down.OK || down.Reachable {
		t.Fatalf("down health = %+v", down)
	}
}

func TestKoboldFramingAndStreaming(t *testing.T) {
	t.Parallel()
	var gotBody map[string]any
	var gotPath string
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if r.URL.Path == "/v1/chat/completions" {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["stream"] == true {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
				_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"},\"finish_reason\":\"stop\"}]}\n\n")
				_, _ = io.WriteString(w, "data: [DONE]\n\n")
				return
			}
			gotBody = body
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"Hello"},"finish_reason":"stop"}]}`)
			return
		}
		if r.URL.Path == "/api/extra/true_max_context_length" {
			_, _ = io.WriteString(w, `{"value":8192}`)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/model") {
			_, _ = io.WriteString(w, `{"result":"kobold-model"}`)
			return
		}
		http.NotFound(w, r)
	})
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolKoboldCpp)
	req := &api.Request{
		Model: "k",
		Messages: []api.Message{
			{Role: "system", Content: "sys"},
			{Role: "user", Content: "hi"},
		},
		Typed:  map[string]any{"temperature": 0.7, "max_tokens": 128, "stop": []string{"STOP"}, "min_p": 0.05, "top_a": 0.25, "repetition_penalty": 1.1},
		Params: map[string]any{"top_p": 0.9},
	}
	full, err := client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req, nil)
	if err != nil || full != "Hello" {
		t.Fatalf("kobold chat full=%q err=%v", full, err)
	}
	if gotPath != "/v1/chat/completions" {
		t.Fatalf("kobold path = %q", gotPath)
	}
	if gotBody["max_tokens"] != float64(128) || gotBody["temperature"] != 0.7 || gotBody["top_p"] != 0.9 ||
		gotBody["min_p"] != 0.05 || gotBody["top_a"] != 0.25 || gotBody["rep_pen"] != 1.1 {
		t.Fatalf("kobold body = %v", gotBody)
	}
	if stops, _ := gotBody["stop"].([]any); len(stops) != 1 || stops[0] != "STOP" {
		t.Fatalf("kobold stop = %v", gotBody["stop"])
	}
	// The messages go as they are, so KoboldCpp can apply the model's format.
	if messages, _ := gotBody["messages"].([]any); len(messages) != 2 {
		t.Fatalf("kobold messages = %v", gotBody["messages"])
	}
	streamReq := &api.Request{Stream: true, Model: "k", Messages: []api.Message{{Role: "user", Content: "hi"}}}
	full, err = client.Chat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, streamReq, nil)
	if err != nil || full != "Hello" {
		t.Fatalf("kobold stream full=%q err=%v", full, err)
	}
	models, err := client.ListModels(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil)
	if err != nil || len(models) != 1 || models[0].ID != "kobold-model" {
		t.Fatalf("kobold models = %+v err=%v", models, err)
	}
	health := client.CheckHealth(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil)
	if !health.OK || health.Models != 1 {
		t.Fatalf("kobold health = %+v", health)
	}

	errSrv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "{\"error\":{\"message\":\"kobold exploded\"}}\n")
	})
	_, err = client.Chat(context.Background(), p, apiEndpoint(errSrv.URL), api.Auth{}, nil, streamReq, nil)
	if err == nil || strings.Contains(err.Error(), "kobold exploded") {
		t.Fatalf("kobold error = %v", err)
	}
}

func TestUpstreamProviders(t *testing.T) {
	t.Parallel()
	var gotPath string
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.EscapedPath()
		switch {
		case strings.HasSuffix(r.URL.Path, "/providers") && strings.Contains(r.URL.Path, "/api/models/"):
			_, _ = io.WriteString(w, `{"supportsProviderSelection":true,"providers":[
				{"provider":"moonshot","displayName":"Moonshot AI","available":true,"quantization":"unknown","maxInputTokens":262144,"supportsPromptCaching":true,"pricing":{"inputPer1kTokens":0.0006,"outputPer1kTokens":0.0025,"cacheReadInputPer1kTokens":0.00015}},
				{"provider":"deepinfra","quantization":"fp4","features":{"promptCaching":false},"pricing":{"cacheReadInputPer1kTokens":0.0001}}]}`)
		case strings.HasSuffix(r.URL.Path, "/endpoints"):
			_, _ = io.WriteString(w, `{"data":{"id":"a/b","endpoints":[
				{"provider_name":"DeepInfra","tag":"deepinfra/fp4","context_length":131072,"supports_implicit_caching":false,"pricing":{"prompt":"0.0000005","completion":"0.000002","input_cache_read":"0.00000025"}},
				{"provider_name":"Anthropic","tag":"anthropic"}]}}`)
		default:
			http.NotFound(w, r)
		}
	})
	client := api.NewClient(api.Options{})
	openRouter := protocolByName(t, api.ProtocolOpenRouter)
	providers, err := client.ListProviders(context.Background(), openRouter, apiEndpoint(srv.URL+"/api/v1"), api.Auth{}, nil, "moonshotai/kimi-k2.6")
	if err != nil {
		t.Fatalf("openrouter providers: %v", err)
	}
	if gotPath != "/api/v1/models/moonshotai/kimi-k2.6/endpoints" || len(providers) != 2 || providers[1].ID != "anthropic" || providers[1].Name != "Anthropic" {
		t.Fatalf("path=%q providers=%+v", gotPath, providers)
	}
	if got := providers[0]; got.ID != "deepinfra/fp4" || got.Name != "DeepInfra" || got.Description != "fp4" ||
		got.ContextWindow != 131072 || got.InputCostPerMillion != 0.5 || got.OutputCostPerMillion != 2 {
		t.Fatalf("openrouter provider = %+v", got)
	}
	if got := providers[0]; got.PromptCache == nil || !*got.PromptCache || got.CachedInputCostPerMillion != 0.25 {
		t.Fatalf("openrouter provider cache = %+v", got)
	}

	nano := protocolByName(t, api.ProtocolNanoGPT)
	providers, err = client.ListProviders(context.Background(), nano, apiEndpoint(srv.URL+"/api/v1"), api.Auth{}, nil, "moonshotai/kimi-k2.6")
	if err != nil {
		t.Fatalf("nanogpt providers: %v", err)
	}
	if gotPath != "/api/models/moonshotai%2Fkimi-k2.6/providers" {
		t.Fatalf("nanogpt escaped path = %q", gotPath)
	}
	if len(providers) != 2 || providers[0].ID != "moonshot" || providers[0].Available == nil || !*providers[0].Available {
		t.Fatalf("nanogpt providers = %+v", providers)
	}
	if got := providers[0]; got.Name != "Moonshot AI" || got.Description != "" || math.Abs(got.InputCostPerMillion-0.6) > 1e-9 || got.OutputCostPerMillion != 2.5 {
		t.Fatalf("nanogpt provider = %+v", got)
	}
	if got := providers[0]; got.ContextWindow != 262144 || got.PromptCache == nil || !*got.PromptCache || math.Abs(got.CachedInputCostPerMillion-0.15) > 1e-9 {
		t.Fatalf("nanogpt provider cache = %+v", got)
	}
	if got := providers[1]; got.Name != "deepinfra" || got.Description != "fp4" || got.PromptCache == nil || *got.PromptCache || got.CachedInputCostPerMillion != 0 {
		t.Fatalf("nanogpt provider = %+v", got)
	}
	empty, err := client.ListProviders(context.Background(), nano, apiEndpoint(srv.URL+"/api/v1"), api.Auth{}, nil, "")
	if err != nil || len(empty) != 0 {
		t.Fatalf("nanogpt empty model = %+v err=%v", empty, err)
	}
	for _, name := range []string{api.ProtocolOpenAI, api.ProtocolKoboldCpp} {
		dir, err := client.ListProviders(context.Background(), protocolByName(t, name), apiEndpoint("http://127.0.0.1:1"), api.Auth{}, nil, "m")
		if err != nil || len(dir) != 0 {
			t.Fatalf("%s providers = %+v err=%v", name, dir, err)
		}
	}
}

func collectStream(t *testing.T, stream *api.ChatStream) []api.StreamEvent {
	t.Helper()
	var events []api.StreamEvent
	for {
		ev, err := stream.Next(context.Background())
		if errors.Is(err, io.EOF) {
			return events
		}
		if err != nil {
			t.Fatalf("Next: %v", err)
		}
		events = append(events, ev)
		if ev.Kind == "done" {
			if _, err := stream.Next(context.Background()); !errors.Is(err, io.EOF) {
				t.Fatalf("Next after done = %v, want io.EOF", err)
			}
			return events
		}
	}
}

func TestOpenChatResponseIDAndMetadata(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	openAI := protocolByName(t, api.ProtocolOpenAI)

	t.Run("openai stream", func(t *testing.T) {
		var path string
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			path = r.URL.Path
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"id\":\"chatcmpl-123\",\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2}}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		})
		stream, err := client.OpenChat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		defer func() { _ = stream.Close() }()
		events := collectStream(t, stream)
		if path != "/chat/completions" {
			t.Fatalf("path = %q", path)
		}
		var text strings.Builder
		var done *api.StreamEvent
		for i := range events {
			switch events[i].Kind {
			case "text":
				text.WriteString(events[i].Text)
			case "done":
				done = &events[i]
			}
		}
		if text.String() != "Hello" {
			t.Fatalf("text = %q", text.String())
		}
		if done == nil || done.ResponseID != "chatcmpl-123" {
			t.Fatalf("done = %+v", done)
		}
		if stream.ResponseID != "chatcmpl-123" || stream.FinalText != "Hello" {
			t.Fatalf("metadata id=%q final=%q", stream.ResponseID, stream.FinalText)
		}
		if stream.Usage == nil || stream.Usage.PromptTokens != 5 || stream.Usage.CompletionTokens != 2 || stream.Usage.TotalTokens != 7 {
			t.Fatalf("usage = %+v", stream.Usage)
		}
	})

	t.Run("openai non-stream variants", func(t *testing.T) {
		cases := []struct {
			name string
			body string
			want string
		}{
			{"id", `{"id":"resp-id","choices":[{"message":{"content":"a"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`, "resp-id"},
			{"response_id", `{"response_id":"resp-rid","choices":[{"message":{"content":"a"}}]}`, "resp-rid"},
			{"nested response.id", `{"response":{"id":"resp-nested"},"choices":[{"message":{"content":"a"}}]}`, "resp-nested"},
			{"absent", `{"choices":[{"message":{"content":"a"}}]}`, ""},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, tc.body)
				})
				stream, err := client.OpenChat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
					&api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
				if err != nil {
					t.Fatalf("OpenChat: %v", err)
				}
				defer func() { _ = stream.Close() }()
				events := collectStream(t, stream)
				var done *api.StreamEvent
				for i := range events {
					if events[i].Kind == "done" {
						done = &events[i]
					}
				}
				if done == nil || done.ResponseID != tc.want || stream.ResponseID != tc.want {
					t.Fatalf("done=%+v ResponseID=%q want %q", done, stream.ResponseID, tc.want)
				}
				if stream.FinalText != "a" {
					t.Fatalf("FinalText = %q", stream.FinalText)
				}
			})
		}
	})

	t.Run("kobold stream and result empty id", func(t *testing.T) {
		kobold := protocolByName(t, api.ProtocolKoboldCpp)
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["stream"] != true {
				w.Header().Set("Content-Type", "application/json")
				_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"Result"}}]}`)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"!\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		})
		stream, err := client.OpenChat(context.Background(), kobold, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "k", Messages: []api.Message{{Role: "user", Content: "hi"}}})
		if err != nil {
			t.Fatalf("OpenChat stream: %v", err)
		}
		events := collectStream(t, stream)
		var done *api.StreamEvent
		for i := range events {
			if events[i].Kind == "done" {
				done = &events[i]
			}
		}
		if done == nil || done.ResponseID != "" || stream.ResponseID != "" || stream.FinalText != "Hi!" {
			t.Fatalf("kobold stream done=%+v metadata id=%q final=%q", done, stream.ResponseID, stream.FinalText)
		}
		_ = stream.Close()

		result, err := client.OpenChat(context.Background(), kobold, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Model: "k", Messages: []api.Message{{Role: "user", Content: "hi"}}})
		if err != nil {
			t.Fatalf("OpenChat result: %v", err)
		}
		events = collectStream(t, result)
		done = nil
		for i := range events {
			if events[i].Kind == "done" {
				done = &events[i]
			}
		}
		if done == nil || done.ResponseID != "" || result.FinalText != "Result" {
			t.Fatalf("kobold result done=%+v final=%q", done, result.FinalText)
		}
		_ = result.Close()
	})

	t.Run("chat emits single done with response id", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"id\":\"chatcmpl-single\",\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		})
		doneCount := 0
		var doneID string
		full, err := client.Chat(context.Background(), openAI, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}},
			func(ev api.StreamEvent) error {
				if ev.Kind == "done" {
					doneCount++
					doneID = ev.ResponseID
				}
				return nil
			})
		if err != nil || full != "x" {
			t.Fatalf("Chat full=%q err=%v", full, err)
		}
		if doneCount != 1 || doneID != "chatcmpl-single" {
			t.Fatalf("doneCount=%d doneID=%q", doneCount, doneID)
		}
	})
}

func TestOpenChatOpenBeforeDelta(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}

	t.Run("returns after first event before rest of stream", func(t *testing.T) {
		release := make(chan struct{})
		var releaseOnce atomic.Bool
		releaseAll := func() {
			if releaseOnce.CompareAndSwap(false, true) {
				close(release)
			}
		}
		defer releaseAll()
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			flusher, _ := w.(http.Flusher)
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			<-release
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"second\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
			if flusher != nil {
				flusher.Flush()
			}
		})
		type openResult struct {
			stream *api.ChatStream
			err    error
		}
		opened := make(chan openResult, 1)
		go func() {
			stream, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
			opened <- openResult{stream: stream, err: err}
		}()
		var stream *api.ChatStream
		select {
		case out := <-opened:
			if out.err != nil {
				t.Fatalf("OpenChat: %v", out.err)
			}
			stream = out.stream
		case <-time.After(3 * time.Second):
			t.Fatal("OpenChat blocked waiting for the full stream")
		}
		defer func() { _ = stream.Close() }()
		ev, err := stream.Next(context.Background())
		if err != nil || ev.Kind != "text" || ev.Text != "first" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		releaseAll()
		ev, err = stream.Next(context.Background())
		if err != nil || ev.Text != "second" {
			t.Fatalf("second Next = %+v err=%v", ev, err)
		}
		ev, err = stream.Next(context.Background())
		if err != nil || ev.Kind != "done" {
			t.Fatalf("done Next = %+v err=%v", ev, err)
		}
	})

	t.Run("blocks until first delayed chunk", func(t *testing.T) {
		allowFirst := make(chan struct{})
		headersWritten := make(chan struct{})
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if flusher, ok := w.(http.Flusher); ok {
				w.WriteHeader(http.StatusOK)
				flusher.Flush()
			}
			close(headersWritten)
			<-allowFirst
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"late\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		})
		opened := make(chan struct {
			stream *api.ChatStream
			err    error
		}, 1)
		go func() {
			stream, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
			opened <- struct {
				stream *api.ChatStream
				err    error
			}{stream, err}
		}()
		<-headersWritten
		select {
		case out := <-opened:
			close(allowFirst)
			if out.stream != nil {
				_ = out.stream.Close()
			}
			t.Fatal("OpenChat returned before the first deliverable event")
		case <-time.After(100 * time.Millisecond):
		}
		close(allowFirst)
		out := <-opened
		if out.err != nil {
			t.Fatalf("OpenChat: %v", out.err)
		}
		ev, err := out.stream.Next(context.Background())
		if err != nil || ev.Kind != "text" || ev.Text != "late" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		_ = out.stream.Close()
	})

	t.Run("non-sse 200 fails pre-delta", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, `<html><body>not a stream</body></html>`)
		})
		stream, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		if stream != nil {
			_ = stream.Close()
			t.Fatal("expected nil stream")
		}
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "non_sse" || !ue.Retryable() {
			t.Fatalf("err = %v (%+v)", err, ue)
		}
	})

	t.Run("in-band error before first delta fails open", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"error\":{\"code\":429,\"message\":\"slow down\",\"type\":\"rate_limit\",\"retry_after\":7}}\n\n")
		})
		_, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v, want UpstreamError", err)
		}
		if ue.Message != "upstream provider error" || ue.Code != "429" || ue.RetryAfter != 7*time.Second || !ue.Retryable() {
			t.Fatalf("ue = %+v retryable=%v", ue, ue.Retryable())
		}
	})
}

func TestOpenChatStatusErrorsAndRetryable(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}

	t.Run("429 retry-after seconds header", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"rate limited","type":"rate_limit"}}`)
		})
		_, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v", err)
		}
		if ue.Status != http.StatusTooManyRequests || ue.RetryAfter != 3*time.Second || !ue.Retryable() {
			t.Fatalf("ue = %+v retryable=%v", ue, ue.Retryable())
		}
		if strings.Contains(ue.Error(), "rate limited") {
			t.Fatalf("upstream error body text leaked: %q", ue.Error())
		}
	})

	t.Run("429 retry-after http date header", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Retry-After", time.Now().Add(30*time.Second).UTC().Format(http.TimeFormat))
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"slow"}}`)
		})
		_, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v", err)
		}
		if ue.RetryAfter <= 0 || ue.RetryAfter > 30*time.Second {
			t.Fatalf("RetryAfter = %v", ue.RetryAfter)
		}
		if !ue.Retryable() {
			t.Fatal("429 not retryable")
		}
	})

	t.Run("401 and 404 not retryable", func(t *testing.T) {
		for _, status := range []int{http.StatusUnauthorized, http.StatusNotFound} {
			srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(status)
				_, _ = io.WriteString(w, `{"error":{"message":"nope","type":"auth_error"}}`)
			})
			_, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
			var ue *api.UpstreamError
			if !errors.As(err, &ue) || ue.Status != status {
				t.Fatalf("status=%d err = %v", status, err)
			}
			if ue.Retryable() {
				t.Fatalf("status %d classified retryable", status)
			}
		}
	})

	t.Run("retryable matrix", func(t *testing.T) {
		cases := []struct {
			name string
			ue   *api.UpstreamError
			want bool
		}{
			{"nil", nil, false},
			{"429", &api.UpstreamError{Status: 429}, true},
			{"500", &api.UpstreamError{Status: 500}, true},
			{"502", &api.UpstreamError{Status: 502}, true},
			{"599", &api.UpstreamError{Status: 599}, true},
			{"400", &api.UpstreamError{Status: 400}, false},
			{"401", &api.UpstreamError{Status: 401, Type: "auth_error"}, false},
			{"404", &api.UpstreamError{Status: 404}, false},
			{"network", &api.UpstreamError{Status: 0, Type: "network"}, true},
			{"timeout", &api.UpstreamError{Status: 200, Type: "timeout"}, true},
			{"non_sse", &api.UpstreamError{Status: 200, Type: "non_sse"}, true},
			{"read", &api.UpstreamError{Status: 200, Type: "read"}, true},
			{"validation", &api.UpstreamError{Status: 0, Type: "validation"}, false},
			{"parse", &api.UpstreamError{Status: 200, Type: "parse"}, false},
			{"canceled", &api.UpstreamError{Status: 0, Type: "canceled"}, false},
			{"in-band 502 code", &api.UpstreamError{Status: 200, Code: "502", Type: "bad_gateway"}, true},
			{"in-band 429 code", &api.UpstreamError{Status: 200, Code: "429"}, true},
			{"status0 503 code", &api.UpstreamError{Status: 0, Code: "503"}, true},
			{"in-band 400 code", &api.UpstreamError{Status: 200, Code: "400"}, false},
		}
		for _, tc := range cases {
			if got := tc.ue.Retryable(); got != tc.want {
				t.Errorf("%s: Retryable() = %v, want %v", tc.name, got, tc.want)
			}
		}
	})
}

func TestOpenChatCancelCloseAndPostDeltaError(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}}

	t.Run("cancel closes body and maps context canceled", func(t *testing.T) {
		serverDone := make(chan struct{}, 1)
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if flusher, ok := w.(http.Flusher); ok {
				_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
				flusher.Flush()
			}
			<-r.Context().Done()
			serverDone <- struct{}{}
		})
		ctx, cancel := context.WithCancel(context.Background())
		stream, err := client.OpenChat(ctx, p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		ev, err := stream.Next(context.Background())
		if err != nil || ev.Text != "hi" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		cancel()
		_, err = stream.Next(context.Background())
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled Next err = %v", err)
		}
		select {
		case <-serverDone:
		case <-time.After(3 * time.Second):
			t.Fatal("server request context was not cancelled")
		}
		if err := stream.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
		if err := stream.Close(); err != nil {
			t.Fatalf("second Close: %v", err)
		}
	})

	t.Run("next ctx cancel and idempotent close", func(t *testing.T) {
		serverDone := make(chan struct{}, 1)
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if flusher, ok := w.(http.Flusher); ok {
				_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
				flusher.Flush()
			}
			<-r.Context().Done()
			serverDone <- struct{}{}
		})
		stream, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		nextCtx, cancelNext := context.WithCancel(context.Background())
		cancelNext()
		_, err = stream.Next(nextCtx)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || !errors.Is(err, context.Canceled) {
			t.Fatalf("Next(canceled ctx) err = %v", err)
		}
		select {
		case <-serverDone:
		case <-time.After(3 * time.Second):
			t.Fatal("Next cancellation did not close upstream body")
		}
		if err := stream.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
		if err := stream.Close(); err != nil {
			t.Fatalf("second Close: %v", err)
		}
	})

	t.Run("close cancels request", func(t *testing.T) {
		serverDone := make(chan struct{}, 1)
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if flusher, ok := w.(http.Flusher); ok {
				_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
				flusher.Flush()
			}
			<-r.Context().Done()
			serverDone <- struct{}{}
		})
		stream, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		if err := stream.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
		if err := stream.Close(); err != nil {
			t.Fatalf("second Close: %v", err)
		}
		select {
		case <-serverDone:
		case <-time.After(3 * time.Second):
			t.Fatal("Close did not close upstream body")
		}
	})

	t.Run("post-delta error returned from Next", func(t *testing.T) {
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: {\"error\":{\"code\":502,\"message\":\"upstream exploded\",\"type\":\"bad_gateway\"}}\n\n")
		})
		stream, err := client.OpenChat(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		defer func() { _ = stream.Close() }()
		ev, err := stream.Next(context.Background())
		if err != nil || ev.Kind != "text" || ev.Text != "partial" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		_, err = stream.Next(context.Background())
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Message != "upstream provider error" || ue.Code != "502" || !ue.Retryable() || strings.Contains(err.Error(), "upstream exploded") {
			t.Fatalf("post-delta err = %v (%+v)", err, ue)
		}
		if _, err := stream.Next(context.Background()); !errors.Is(err, io.EOF) {
			t.Fatalf("Next after error = %v, want io.EOF", err)
		}
		if stream.FinalText != "partial" {
			t.Fatalf("FinalText = %q", stream.FinalText)
		}
	})
}

type countingProtocol struct {
	api.Protocol
	parseCalls atomic.Int32
}

func (p *countingProtocol) ParseChat(stream bool, r io.Reader, emit func(api.StreamEvent) error) error {
	p.parseCalls.Add(1)
	return p.Protocol.ParseChat(stream, r, emit)
}

func TestOpenChatUsesSingleParseChatPath(t *testing.T) {
	t.Parallel()
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: {\"id\":\"resp-1\",\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	})
	counting := &countingProtocol{Protocol: protocolByName(t, api.ProtocolOpenAI)}
	client := api.NewClient(api.Options{})
	stream, err := client.OpenChat(context.Background(), counting, apiEndpoint(srv.URL), api.Auth{}, nil,
		&api.Request{Stream: true, Model: "m", Messages: []api.Message{{Role: "user", Content: "hi"}}})
	if err != nil {
		t.Fatalf("OpenChat: %v", err)
	}
	events := collectStream(t, stream)
	_ = stream.Close()
	if counting.parseCalls.Load() != 1 {
		t.Fatalf("ParseChat calls = %d, want 1", counting.parseCalls.Load())
	}
	if len(events) == 0 || events[len(events)-1].Kind != "done" || events[len(events)-1].ResponseID != "resp-1" {
		t.Fatalf("events = %+v", events)
	}
}

func TestGenerateImageRequestFramingAndResponse(t *testing.T) {
	t.Parallel()
	var gotPath, gotAuth, gotExtra string
	var gotBody map[string]any
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		gotExtra = r.Header.Get("X-Extra")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"img-resp-1","data":[{"b64_json":"aGVsbG8=","revised_prompt":"a nicer cat"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}`)
	})
	client := api.NewClient(api.Options{})
	result, err := client.GenerateImage(context.Background(), protocolByName(t, api.ProtocolOpenAI),
		apiEndpoint(srv.URL), api.Auth{Mode: "bearer", Value: "sk-image"}, map[string]string{"X-Extra": "yes"},
		&api.Request{
			Kind:  "images",
			Model: "gpt-image-1",
			Typed: map[string]any{
				"prompt":          "a cat",
				"n":               1,
				"response_format": "b64_json",
				"size":            "512x512",
				"steps":           4,
			},
			Params:     map[string]any{"seed": 7, "style": "vivid"},
			RawRequest: json.RawMessage(`{"prompt":"raw prompt"}`),
		})
	if err != nil {
		t.Fatalf("GenerateImage: %v", err)
	}
	if gotPath != "/images/generations" {
		t.Fatalf("path = %q", gotPath)
	}
	if gotAuth != "Bearer sk-image" || gotExtra != "yes" {
		t.Fatalf("auth=%q extra=%q", gotAuth, gotExtra)
	}
	if gotBody["model"] != "gpt-image-1" || gotBody["prompt"] != "raw prompt" || gotBody["n"] != float64(1) {
		t.Fatalf("body core = %v", gotBody)
	}
	if gotBody["response_format"] != "b64_json" || gotBody["size"] != "512x512" ||
		gotBody["steps"] != float64(4) || gotBody["seed"] != float64(7) || gotBody["style"] != "vivid" {
		t.Fatalf("body attributes = %v", gotBody)
	}
	if _, ok := gotBody["messages"]; ok {
		t.Fatalf("image body leaked messages: %v", gotBody)
	}
	if _, ok := gotBody["stream"]; ok {
		t.Fatalf("image body leaked stream: %v", gotBody)
	}
	if result.ResponseID != "img-resp-1" || len(result.Images) != 1 {
		t.Fatalf("result = %+v", result)
	}
	if image := result.Images[0]; image.B64JSON != "aGVsbG8=" || image.RevisedPrompt != "a nicer cat" {
		t.Fatalf("image = %+v", image)
	}
	if result.Usage == nil || result.Usage.PromptTokens != 12 || result.Usage.CompletionTokens != 3 || result.Usage.TotalTokens != 15 {
		t.Fatalf("usage = %+v", result.Usage)
	}

	for _, tc := range []struct {
		name     string
		basePath string
		wantPath string
	}{
		{api.ProtocolOpenAI, "", "/images/generations"},
		{api.ProtocolOpenRouter, "/api/v1", "/api/v1/images/generations"},
		{api.ProtocolNanoGPT, "", "/api/v1/images/generations"},
	} {
		var path string
		pathSrv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			path = r.URL.Path
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"aGVsbG8="}]}`)
		})
		_, err := client.GenerateImage(context.Background(), protocolByName(t, tc.name),
			apiEndpoint(pathSrv.URL+tc.basePath), api.Auth{},
			nil, &api.Request{Kind: "images", Model: "m", Typed: map[string]any{"prompt": "p"}})
		if err != nil {
			t.Fatalf("%s GenerateImage: %v", tc.name, err)
		}
		if path != tc.wantPath {
			t.Fatalf("%s path = %q, want %q", tc.name, path, tc.wantPath)
		}
	}
}

func TestGenerateImageNativeChatFramingAndParseShapes(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)

	t.Run("request body and message images", func(t *testing.T) {
		var gotBody map[string]any
		var gotPath string
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/chat/completions" {
				http.NotFound(w, r)
				return
			}
			gotPath = r.URL.Path
			_ = json.NewDecoder(r.Body).Decode(&gotBody)
			_, _ = io.WriteString(w, `{"id":"chat-img-1","choices":[{"message":{"images":[{"type":"image_url","image_url":{"url":"data:image/png;base64,QUJD"}},{"url":"https://example.test/x.png"}]}}],"usage":{"prompt_tokens":4,"completion_tokens":2}}`)
		})
		result, err := client.GenerateImage(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil,
			&api.Request{
				Kind:     "chat",
				Model:    "multimodal-model",
				Messages: []api.Message{{Role: "user", Content: "draw a cat"}},
				Typed:    map[string]any{"modalities": []string{"image", "text"}, "n": 1},
				Params:   map[string]any{"custom": "yes"},
			})
		if err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if gotPath != "/chat/completions" {
			t.Fatalf("path = %q", gotPath)
		}
		modalities, _ := gotBody["modalities"].([]any)
		if len(modalities) != 2 || modalities[0] != "image" || modalities[1] != "text" || gotBody["n"] != float64(1) || gotBody["custom"] != "yes" {
			t.Fatalf("body = %v", gotBody)
		}
		if gotBody["stream"] != false || gotBody["model"] != "multimodal-model" {
			t.Fatalf("body chat framing = %v", gotBody)
		}
		if msgs, _ := gotBody["messages"].([]any); len(msgs) != 1 {
			t.Fatalf("messages = %v", gotBody["messages"])
		}
		if result.ResponseID != "chat-img-1" || len(result.Images) != 2 {
			t.Fatalf("result = %+v", result)
		}
		if result.Images[0].URL != "data:image/png;base64,QUJD" || result.Images[1].URL != "https://example.test/x.png" {
			t.Fatalf("images = %+v", result.Images)
		}
		if result.Usage == nil || result.Usage.TotalTokens != 6 {
			t.Fatalf("usage = %+v", result.Usage)
		}
	})

	cases := []struct {
		name string
		body string
		want []api.ImageData
	}{
		{
			"content parts image_url and inline_data",
			`{"choices":[{"message":{"content":[{"type":"text","text":"hi"},{"type":"image_url","image_url":{"url":"https://example.test/a.png"}},{"type":"image","inline_data":{"mime_type":"image/png","data":"QUJD"}}]}}]}`,
			[]api.ImageData{
				{URL: "https://example.test/a.png"},
				{B64JSON: "QUJD", MimeType: "image/png"},
			},
		},
		{
			"string bare data URL",
			`{"choices":[{"message":{"content":"data:image/png;base64,QUJD"}}]}`,
			[]api.ImageData{{URL: "data:image/png;base64,QUJD"}},
		},
		{
			"plain text content ignored",
			`{"choices":[{"message":{"content":"just text"}}],"data":[{"b64_json":"QUJD","revised_prompt":"better"}]}`,
			[]api.ImageData{{B64JSON: "QUJD", RevisedPrompt: "better"}},
		},
		{
			"data fallback b64 and url",
			`{"data":[{"b64_json":"QUJD"},{"url":"https://example.test/b.png","media_type":"image/webp"}]}`,
			[]api.ImageData{
				{B64JSON: "QUJD"},
				{URL: "https://example.test/b.png", MimeType: "image/webp"},
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
				_, _ = io.WriteString(w, tc.body)
			})
			result, err := client.GenerateImage(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil,
				&api.Request{Kind: "chat", Model: "m", Messages: []api.Message{{Role: "user", Content: "draw"}}})
			if err != nil {
				t.Fatalf("GenerateImage: %v", err)
			}
			if len(result.Images) != len(tc.want) {
				t.Fatalf("images = %+v, want %+v", result.Images, tc.want)
			}
			for i := range tc.want {
				if result.Images[i] != tc.want[i] {
					t.Fatalf("image[%d] = %+v, want %+v", i, result.Images[i], tc.want[i])
				}
			}
		})
	}

	t.Run("in-band error and empty images", func(t *testing.T) {
		errSrv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"x"}}],"error":{"message":"upstream refused","type":"bad_request"}}`)
		})
		_, err := client.GenerateImage(context.Background(), p, apiEndpoint(errSrv.URL), api.Auth{}, nil,
			&api.Request{Kind: "chat", Model: "m", Messages: []api.Message{{Role: "user", Content: "draw"}}})
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "bad_request" || strings.Contains(err.Error(), "upstream refused") {
			t.Fatalf("in-band err = %v (%+v)", err, ue)
		}
		emptySrv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"no image"}}]}`)
		})
		_, err = client.GenerateImage(context.Background(), p, apiEndpoint(emptySrv.URL), api.Auth{}, nil,
			&api.Request{Kind: "chat", Model: "m", Messages: []api.Message{{Role: "user", Content: "draw"}}})
		if !errors.As(err, &ue) || ue.Type != "parse" || !strings.Contains(err.Error(), "no images") {
			t.Fatalf("empty err = %v (%+v)", err, ue)
		}
	})
}

func TestGenerateImageStatusErrorsAndUnsupported(t *testing.T) {
	t.Parallel()
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Kind: "images", Model: "m", Typed: map[string]any{"prompt": "p"}}

	t.Run("status errors and retry classification", func(t *testing.T) {
		var requests int32
		srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&requests, 1)
			w.Header().Set("Retry-After", "2")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"rate limited","type":"rate_limit"}}`)
		})
		_, err := client.GenerateImage(context.Background(), p, apiEndpoint(srv.URL), api.Auth{}, nil, req)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) {
			t.Fatalf("err = %v", err)
		}
		if ue.Status != http.StatusTooManyRequests || ue.Message != "Too Many Requests" || ue.RetryAfter != 2*time.Second || !ue.Retryable() || strings.Contains(err.Error(), "rate limited") {
			t.Fatalf("ue = %+v err=%v", ue, err)
		}
		if atomic.LoadInt32(&requests) != 1 {
			t.Fatalf("requests = %d, want 1", requests)
		}
		authSrv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"message":"bad key","type":"auth_error"}}`)
		})
		_, err = client.GenerateImage(context.Background(), p, apiEndpoint(authSrv.URL), api.Auth{}, nil, req)
		if !errors.As(err, &ue) || ue.Status != http.StatusUnauthorized || ue.Retryable() {
			t.Fatalf("auth err = %v (%+v)", err, ue)
		}
	})

	t.Run("malformed and empty image response", func(t *testing.T) {
		malformed := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{not json`)
		})
		_, err := client.GenerateImage(context.Background(), p, apiEndpoint(malformed.URL), api.Auth{}, nil, req)
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "parse" {
			t.Fatalf("malformed err = %v (%+v)", err, ue)
		}
		empty := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"data":[]}`)
		})
		_, err = client.GenerateImage(context.Background(), p, apiEndpoint(empty.URL), api.Auth{}, nil, req)
		if !errors.As(err, &ue) || ue.Type != "parse" || !strings.Contains(err.Error(), "no images") {
			t.Fatalf("empty err = %v (%+v)", err, ue)
		}
	})

	t.Run("unsupported protocol and kind", func(t *testing.T) {
		_, err := client.GenerateImage(context.Background(), protocolByName(t, api.ProtocolKoboldCpp),
			apiEndpoint("http://127.0.0.1:1"), api.Auth{}, nil, &api.Request{Kind: "chat", Model: "m"})
		if !apperr.Is(err, apperr.CodeNotConfigured) {
			t.Fatalf("kobold err = %v, want not_configured", err)
		}
		_, err = client.GenerateImage(context.Background(), p, apiEndpoint("http://127.0.0.1:1"), api.Auth{}, nil,
			&api.Request{Kind: "bogus", Model: "m"})
		var ue *api.UpstreamError
		if !errors.As(err, &ue) || ue.Type != "validation" {
			t.Fatalf("bogus kind err = %v (%+v)", err, ue)
		}
	})
}

func TestEndpointModes(t *testing.T) {
	t.Parallel()
	paths := make(chan string, 2)
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		paths <- r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portText, err := net.SplitHostPort(u.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(portText)
	client := api.NewClient(api.Options{})
	p := protocolByName(t, api.ProtocolOpenAI)
	req := &api.Request{Model: "m", Messages: []api.Message{{Role: "user", Content: "x"}}}
	if _, err := client.Chat(context.Background(), p,
		api.Endpoint{Mode: "fixed", Host: host, Port: port}, api.Auth{}, nil, req, nil); err != nil {
		t.Fatalf("fixed endpoint: %v", err)
	}
	if got := <-paths; got != "/v1/chat/completions" {
		t.Fatalf("fixed endpoint path = %q", got)
	}
	if _, err := client.Chat(context.Background(), p,
		api.Endpoint{Mode: "client"}, api.Auth{}, nil, req, nil); err == nil {
		t.Fatal("removed client endpoint mode accepted")
	}
	if _, err := client.Chat(context.Background(), p,
		api.Endpoint{Mode: "bogus"}, api.Auth{}, nil, req, nil); err == nil {
		t.Fatal("unknown endpoint mode accepted")
	}
}
