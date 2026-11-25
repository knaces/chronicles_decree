package api_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
)

// TestIsLocalHost pins the shared local-host predicate: empty and localhost
// names, .local, and loopback/private/link-local literals are local; public
// names and addresses are not.
func TestIsLocalHost(t *testing.T) {
	t.Parallel()
	for _, host := range []string{"", "localhost", "LOCALHOST", "printer.local", "127.0.0.1", "::1", "10.1.2.3", "192.168.1.9", "fd00::10", "169.254.1.1", "[::1]"} {
		if !api.IsLocalHost(host) {
			t.Errorf("IsLocalHost(%q) = false, want true", host)
		}
	}
	for _, host := range []string{"example.com", "8.8.8.8", "2001:4860:4860::8888", "not.local.example.com"} {
		if api.IsLocalHost(host) {
			t.Errorf("IsLocalHost(%q) = true, want false", host)
		}
	}
}

func TestProviderCatalogIsStrict(t *testing.T) {
	t.Parallel()
	if _, ok := api.Provider("openai"); !ok {
		t.Fatal("openai provider missing")
	}
	if _, ok := api.Provider("koboldcpp"); !ok {
		t.Fatal("koboldcpp provider missing")
	}
	if _, ok := api.Provider("openrouter"); !ok {
		t.Fatal("openrouter provider missing")
	}
	if _, ok := api.Provider("nanogpt"); !ok {
		t.Fatal("nanogpt provider missing")
	}
	if _, ok := api.Provider("definitely-not-real"); ok {
		t.Fatal("unknown provider was accepted")
	}
}

func TestGenericProviderInfersPresetPaths(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	a, err := m.CreateAPI(ctx, api.API{
		Name:       "nano",
		Protocol:   api.ProviderOpenAI,
		Connection: "https://api.nano-gpt.com",
		Config:     &api.APIConfig{AuthSchemeField: "none"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	rc, err := m.ResolveAPI(ctx, a.ID)
	if err != nil {
		t.Fatalf("ResolveAPI: %v", err)
	}
	if rc.ModelsPath != "/api/v1/models?detailed=true" || rc.ChatPath != "/api/v1/chat/completions" ||
		rc.ImagePath != "/api/v1/images/generations" {
		t.Fatalf("paths = %+v", rc)
	}
	if rc.EffectiveProvider != api.ProviderNanoGPT {
		t.Fatalf("effective provider = %q", rc.EffectiveProvider)
	}
	conn, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "nano chat", APIID: a.ID,
		Config: &api.ConnectionConfig{Model: "test-model"},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	connRC, err := m.ResolveConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	if connRC.ModelsPath != "/api/v1/models?detailed=true" {
		t.Fatalf("connection models path = %q", connRC.ModelsPath)
	}
	// An image connection uses NanoGPT's image catalog, not the text list.
	imageConn, err := m.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "nano image", APIID: a.ID,
		Config: &api.ConnectionConfig{Model: "image-model"},
	})
	if err != nil {
		t.Fatalf("CreateConnection image: %v", err)
	}
	imageRC, err := m.ResolveConnection(ctx, imageConn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection image: %v", err)
	}
	if imageRC.ModelsPath != "/api/v1/image-models" {
		t.Fatalf("image models path = %q", imageRC.ModelsPath)
	}
}

func TestGenericProviderKeepsOpenAIPaths(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	a, err := m.CreateAPI(ctx, api.API{
		Name:       "openai",
		Protocol:   api.ProviderOpenAI,
		Connection: "https://api.openai.com/v1",
		Config:     &api.APIConfig{AuthSchemeField: "none"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	rc, err := m.ResolveAPI(ctx, a.ID)
	if err != nil {
		t.Fatalf("ResolveAPI: %v", err)
	}
	if rc.ModelsPath != "/models" || rc.EffectiveProvider != "" {
		t.Fatalf("resolved = %+v", rc)
	}
}

// TestConnectionProviderSelector pins the connection provider field as the
// aggregate-router selector, separate from the API account label.
func TestConnectionProviderSelector(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	a, err := m.CreateAPI(ctx, api.API{
		Name: "nano account", Connection: "https://api.nano-gpt.com",
		Protocol: api.ProviderNanoGPT,
		Config:   &api.APIConfig{AuthSchemeField: "none"},
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	c, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "chat", APIID: a.ID, Provider: "novita",
		Config: &api.ConnectionConfig{Model: "moonshotai/kimi-k2.6", ProviderSticky: true},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	rc, err := m.ResolveConnection(ctx, c.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	if rc.Provider != "nano account" || rc.UpstreamProvider != "novita" || !rc.ProviderSticky {
		t.Fatalf("resolved provider fields = %q / %q / %v", rc.Provider, rc.UpstreamProvider, rc.ProviderSticky)
	}
}

func TestProviderPresetDefaults(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	for _, tc := range []struct {
		protocol, base, chat, models, image string
	}{
		{api.ProviderOpenRouter, "https://openrouter.ai/api/v1", "/chat/completions", "/models", "/images/generations"},
		{api.ProviderNanoGPT, "https://api.nano-gpt.com", "/api/v1/chat/completions", "/api/v1/models?detailed=true", "/api/v1/images/generations"},
	} {
		a, err := m.CreateAPI(ctx, api.API{
			Name:     tc.protocol,
			Protocol: tc.protocol,
			Config:   &api.APIConfig{AuthSchemeField: "none"},
		})
		if err != nil {
			t.Fatalf("CreateAPI(%s): %v", tc.protocol, err)
		}
		if a.Connection != tc.base {
			t.Fatalf("%s base = %q, want %q", tc.protocol, a.Connection, tc.base)
		}
		conn, err := m.CreateConnection(ctx, api.Connection{
			Type: "chat", Name: tc.protocol, APIID: a.ID,
			Config: &api.ConnectionConfig{Model: "test-model"},
		})
		if err != nil {
			t.Fatalf("CreateConnection(%s): %v", tc.protocol, err)
		}
		rc, err := m.ResolveConnection(ctx, conn.ID)
		if err != nil {
			t.Fatalf("ResolveConnection(%s): %v", tc.protocol, err)
		}
		if rc.Connection != tc.base || rc.ChatPath != tc.chat ||
			rc.ModelsPath != tc.models || rc.ImagePath != tc.image {
			t.Fatalf("%s resolved = %+v", tc.protocol, rc)
		}
	}
}

func TestEndpointResolutionModes(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	next := 0
	localAPI := func(mode string, patch func(*api.EndpointConfig)) api.API {
		t.Helper()
		next++
		ep := api.EndpointConfig{Mode: mode, Scheme: "http"}
		if patch != nil {
			patch(&ep)
		}
		a, err := m.CreateAPI(ctx, api.API{
			Name:     fmt.Sprintf("local-%d", next),
			Protocol: api.ProviderKoboldCpp,
			Config:   &api.APIConfig{Endpoint: ep, AuthSchemeField: "none"},
		})
		if err != nil {
			t.Fatalf("create kobold api %s: %v", mode, err)
		}
		return a
	}
	connectionFor := func(a api.API) api.Connection {
		t.Helper()
		conn, err := m.CreateConnection(ctx, api.Connection{
			Type: "chat", Name: "profile-" + fmt.Sprint(a.ID), APIID: a.ID,
			Config: &api.ConnectionConfig{Model: "local-model"},
		})
		if err != nil {
			t.Fatalf("create connection: %v", err)
		}
		return conn
	}

	remoteCtx := api.WithClientInfo(ctx, api.ClientInfo{
		RemoteIP: "192.168.1.42", ProxyIP: "10.0.0.2", HintIP: "192.168.1.77",
	})
	clientAPI := localAPI("client", func(ep *api.EndpointConfig) {
		ep.Port = 5001
		ep.Client = api.ClientEndpointConfig{Source: "auto"}
	})
	rc, err := m.ResolveConnection(remoteCtx, connectionFor(clientAPI).ID)
	if err != nil {
		t.Fatalf("resolve client: %v", err)
	}
	if rc.Connection != "http://192.168.1.42:5001" || rc.EndpointSource != "remote" {
		t.Fatalf("client endpoint = %q source=%q", rc.Connection, rc.EndpointSource)
	}

	proxyAPI := localAPI("client", func(ep *api.EndpointConfig) {
		ep.Port = 5001
		ep.Client = api.ClientEndpointConfig{Source: "auto", TrustProxy: true}
	})
	rc, err = m.ResolveConnection(remoteCtx, connectionFor(proxyAPI).ID)
	if err != nil || rc.Connection != "http://10.0.0.2:5001" || rc.EndpointSource != "proxy" {
		t.Fatalf("proxy endpoint = %+v, %v", rc, err)
	}

	hintAPI := localAPI("client", func(ep *api.EndpointConfig) {
		ep.Port = 5001
		ep.Client = api.ClientEndpointConfig{Source: "hint"}
	})
	rc, err = m.ResolveConnection(remoteCtx, connectionFor(hintAPI).ID)
	if err != nil || rc.Connection != "http://192.168.1.77:5001" || rc.EndpointSource != "hint" {
		t.Fatalf("hint endpoint = %+v, %v", rc, err)
	}

	fixedAPI := localAPI("fixed", func(ep *api.EndpointConfig) {
		ep.Host = "10.1.2.3"
		ep.Port = 5001
	})
	rc, err = m.ResolveConnection(ctx, connectionFor(fixedAPI).ID)
	if err != nil || rc.Connection != "http://10.1.2.3:5001" || rc.EndpointSource != "fixed" {
		t.Fatalf("fixed endpoint = %+v, %v", rc, err)
	}

	ipv6API := localAPI("fixed", func(ep *api.EndpointConfig) {
		ep.Host = "fd00::10"
		ep.Port = 5001
	})
	rc, err = m.ResolveConnection(ctx, connectionFor(ipv6API).ID)
	if err != nil || rc.Connection != "http://[fd00::10]:5001" {
		t.Fatalf("ipv6 endpoint = %+v, %v", rc, err)
	}
}

func TestEndpointValidation(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	if _, err := m.CreateAPI(ctx, api.API{
		Protocol: api.ProviderKoboldCpp,
		Config: &api.APIConfig{Endpoint: api.EndpointConfig{
			Mode: "fixed", Host: "http://bad/path", Port: 5001,
		}},
	}); err == nil {
		t.Fatal("fixed endpoint with a path was accepted")
	}
}

func TestListModelsReadsProviderMetadata(t *testing.T) {
	t.Parallel()
	payload := `{"object":"list","data":[
	  {"id":"openai/gpt-6.1-sol","object":"model","owned_by":"openai",
	   "context_length":1050000,"max_output_tokens":128000,
	   "capabilities":{"vision":true,"reasoning":true},
	   "architecture":{"output_modalities":["text"]},
	   "pricing":{"prompt":2,"completion":10,"unit":"per_million_tokens"}},
	  {"id":"pruna-ai/p-image","owned_by":"prunaai","context_length":0,
	   "architecture":{"output_modalities":["image"]},"category":"image"},
	  {"id":"some-embedding","owned_by":"x","pricing":{"prompt":0.1,"completion":0}}
	]}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/models" || r.URL.Query().Get("detailed") != "true" {
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, payload)
	}))
	t.Cleanup(srv.Close)

	rc := api.ResolvedConnection{
		API: api.ProviderNanoGPT, Type: "chat", Connection: srv.URL,
		ModelsPath: "/api/v1/models?detailed=true", AuthScheme: "none",
	}
	models, err := api.NewClient().ListModels(context.Background(), rc, "")
	if err != nil {
		t.Fatalf("ListModels: %v", err)
	}
	if len(models) != 3 {
		t.Fatalf("models = %+v", models)
	}
	byID := map[string]api.Model{}
	for _, m := range models {
		byID[m.ID] = m
	}
	gpt := byID["openai/gpt-6.1-sol"]
	if gpt.ContextWindow != 1050000 || gpt.MaxOutputTokens != 128000 ||
		gpt.InputCostPerMillion != 2 || gpt.OutputCostPerMillion != 10 ||
		!gpt.SupportsVision || !gpt.SupportsReasoning || gpt.Mode != "chat" ||
		gpt.MetadataSource != "provider" {
		t.Fatalf("gpt metadata = %+v", gpt)
	}
	if byID["pruna-ai/p-image"].Mode != "image_generation" {
		t.Fatalf("image mode = %q", byID["pruna-ai/p-image"].Mode)
	}
	// Per-token pricing (OpenRouter style) is scaled to per-million.
	if got := byID["some-embedding"].InputCostPerMillion; got != 100000 {
		t.Fatalf("per-token price scaled = %v", got)
	}

	// An image connection keeps image modes; a chat connection drops them.
	if out := api.FilterModelsForType(models, "image"); len(out) != 1 || out[0].ID != "pruna-ai/p-image" {
		t.Fatalf("image filter = %+v", out)
	}
	// The chat filter keeps the text model and drops both the image family
	// and the id-only embedding (inferred from its name).
	if out := api.FilterModelsForType(models, "chat"); len(out) != 1 || out[0].ID != "openai/gpt-6.1-sol" {
		t.Fatalf("chat filter = %+v", out)
	}
}

// TestFilterModelsUnknownCatalog keeps an entirely signal-free catalog
// unchanged so a picker never empties because of naming conventions.
func TestFilterModelsUnknownCatalog(t *testing.T) {
	t.Parallel()
	models := []api.Model{{ID: "a"}, {ID: "b"}}
	if out := api.FilterModelsForType(models, "image"); len(out) != 2 {
		t.Fatalf("unknown catalog filter = %+v", out)
	}
	if out := api.FilterModelsForType(models, "chat"); len(out) != 2 {
		t.Fatalf("unknown catalog chat filter = %+v", out)
	}
}

func TestOpenAIAndOpenRouterModelShapes(t *testing.T) {
	t.Parallel()
	minimal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"object":"list","data":[
		  {"id":"gpt-4o-mini","object":"model","created":1,"owned_by":"openai"}
		]}`)
	}))
	t.Cleanup(minimal.Close)
	rich := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{"data":[
		  {"id":"openai/gpt-4o","context_length":128000,
		   "top_provider":{"max_completion_tokens":16384},
		   "pricing":{"prompt":"0.0000025","completion":"0.00001"},
		   "architecture":{"output_modalities":["text"]}}
		]}`)
	}))
	t.Cleanup(rich.Close)

	c := api.NewClient()
	openai, err := c.ListModels(context.Background(), api.ResolvedConnection{
		API: api.ProviderOpenAI, Connection: minimal.URL, ModelsPath: "/models", AuthScheme: "none",
	}, "")
	if err != nil || len(openai) != 1 || openai[0].ID != "gpt-4o-mini" {
		t.Fatalf("openai models = %+v, %v", openai, err)
	}
	if openai[0].ContextWindow != 0 || openai[0].MetadataSource != "" {
		t.Fatalf("openai metadata should be empty: %+v", openai[0])
	}

	openrouter, err := c.ListModels(context.Background(), api.ResolvedConnection{
		API: api.ProviderOpenRouter, Connection: rich.URL, ModelsPath: "/models", AuthScheme: "none",
	}, "")
	if err != nil || len(openrouter) != 1 {
		t.Fatalf("openrouter models = %+v, %v", openrouter, err)
	}
	got := openrouter[0]
	// OpenRouter publishes top_provider.max_completion_tokens and per-token
	// string prices; both normalize to the same fields OpenAI/NanoGPT fill.
	if got.ContextWindow != 128000 || got.MaxOutputTokens != 16384 ||
		got.InputCostPerMillion != 2.5 || got.OutputCostPerMillion != 10 ||
		got.Mode != "chat" || got.MetadataSource != "provider" {
		t.Fatalf("openrouter metadata = %+v", got)
	}
}

func TestOpenAIAndOpenRouterPaths(t *testing.T) {
	t.Parallel()
	for _, protocol := range []string{api.ProviderOpenAI, api.ProviderOpenRouter} {
		if got := api.ModelsPath(protocol, "chat"); got != "/models" {
			t.Fatalf("%s chat models path = %q", protocol, got)
		}
		if got := api.ModelsPath(protocol, "image"); got != "/models" {
			t.Fatalf("%s image models path = %q", protocol, got)
		}
		spec, ok := api.Provider(protocol)
		if !ok {
			t.Fatalf("%s missing", protocol)
		}
		if spec.DefaultChatPath != "/chat/completions" || spec.DefaultImagePath != "/images/generations" {
			t.Fatalf("%s paths = %+v", protocol, spec)
		}
	}
}

func TestKoboldNativeTransport(t *testing.T) {
	t.Parallel()
	var got map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/generate":
			body, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(body, &got)
			_, _ = io.WriteString(w, `{"results":[{"text":"native reply"}]}`)
		case "/api/extra/generate/stream":
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"token\":\"na\"}\n\n")
			_, _ = io.WriteString(w, "data: {\"token\":\"tive\"}\n\n")
			_, _ = io.WriteString(w, "data: {\"finish_reason\":\"stop\"}\n\n")
		case "/api/v1/model":
			_, _ = io.WriteString(w, `{"result":"local-model"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	providerConfig, _ := json.Marshal(api.KoboldConfig{
		MaxContextLength: 4096,
		RepPen:           1.1,
	})
	rc := api.ResolvedConnection{
		API: api.ProviderKoboldCpp, Type: "chat", Model: "local-model",
		Connection: srv.URL, AuthScheme: "none",
		ProviderConfig: providerConfig,
	}
	var deltas strings.Builder
	reply, err := api.NewClient().Stream(context.Background(), rc, "",
		[]api.Message{{Role: "system", Content: "sys"}, {Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: false, MaxTokens: 32, Temperature: 0.7},
		func(d api.Delta) error {
			if d.Text != "" {
				deltas.WriteString(d.Text)
			}
			return nil
		})
	if err != nil || reply != "native reply" {
		t.Fatalf("native reply = %q, %v", reply, err)
	}
	prompt, _ := got["prompt"].(string)
	if !strings.Contains(prompt, "sys") || !strings.Contains(prompt, "User: hi") || !strings.Contains(prompt, "Assistant:") {
		t.Fatalf("prompt = %q", prompt)
	}
	if got["max_context_length"] != float64(4096) || got["max_length"] != float64(32) || got["rep_pen"] != 1.1 {
		t.Fatalf("native body = %+v", got)
	}

	deltas.Reset()
	reply, err = api.NewClient().Stream(context.Background(), rc, "",
		[]api.Message{{Role: "user", Content: "hi"}},
		api.ChatOptions{Stream: true}, func(d api.Delta) error {
			if d.Text != "" {
				deltas.WriteString(d.Text)
			}
			return nil
		})
	if err != nil || reply != "native" || deltas.String() != "native" {
		t.Fatalf("stream reply = %q deltas=%q err=%v", reply, deltas.String(), err)
	}

	models, err := api.NewClient().ListModels(context.Background(), rc, "")
	if err != nil || len(models) != 1 || models[0].ID != "local-model" {
		t.Fatalf("models = %+v, %v", models, err)
	}
	health := api.NewClient().CheckHealth(context.Background(), rc, "")
	if !health.OK || !health.Reachable || health.Models != 1 {
		t.Fatalf("health = %+v", health)
	}
}
