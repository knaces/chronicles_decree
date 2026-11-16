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

func TestProviderCatalogIsStrict(t *testing.T) {
	t.Parallel()
	if _, ok := api.Provider("openai"); !ok {
		t.Fatal("openai provider missing")
	}
	if _, ok := api.Provider("koboldcpp"); !ok {
		t.Fatal("koboldcpp provider missing")
	}
	if _, ok := api.Provider("definitely-not-real"); ok {
		t.Fatal("unknown provider was accepted")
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
			Name: fmt.Sprintf("local-%d", next), Type: "chat",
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

func TestEndpointValidationAndFallback(t *testing.T) {
	t.Parallel()
	m := newManager(t)
	ctx := context.Background()
	if _, err := m.CreateAPI(ctx, api.API{
		Type: "chat", Protocol: api.ProviderKoboldCpp,
		Config: &api.APIConfig{Endpoint: api.EndpointConfig{
			Mode: "fixed", Host: "http://bad/path", Port: 5001,
		}},
	}); err == nil {
		t.Fatal("fixed endpoint with a path was accepted")
	}
	// Legacy connection-level endpoint remains readable as a fallback.
	a, err := m.CreateAPI(ctx, api.API{Type: "chat", Protocol: api.ProviderKoboldCpp})
	if err != nil {
		t.Fatalf("create kobold api: %v", err)
	}
	conn, err := m.CreateConnection(ctx, api.Connection{
		Type: "chat", Name: "legacy-hint", APIID: a.ID,
		Config: &api.ConnectionConfig{
			Model: "local-model",
			Endpoint: api.EndpointConfig{
				Mode: "client", Port: 5001,
				Client: api.ClientEndpointConfig{Source: "hint"},
			},
		},
	})
	if err != nil {
		t.Fatalf("create legacy connection: %v", err)
	}
	// Public hints are ignored and fall back to the remote socket.
	rc, err := m.ResolveConnection(api.WithClientInfo(ctx, api.ClientInfo{
		RemoteIP: "192.168.1.42", HintIP: "8.8.8.8",
	}), conn.ID)
	if err != nil || rc.Connection != "http://192.168.1.42:5001" || rc.EndpointSource != "remote" {
		t.Fatalf("legacy endpoint fallback = %+v, %v", rc, err)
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
