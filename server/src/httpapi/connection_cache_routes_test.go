package httpapi_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/storage"
)

type cacheGroupsResponse struct {
	Groups []cacheGroupBody `json:"groups"`
}

type cacheGroupBody struct {
	Key      string             `json:"key"`
	Endpoint string             `json:"endpoint"`
	Provider string             `json:"provider"`
	Model    string             `json:"model"`
	Variants []cacheVariantBody `json:"variants"`
}

type cacheVariantBody struct {
	Key         string                `json:"key"`
	Label       string                `json:"label"`
	Connections []cacheConnectionBody `json:"connections"`
}

type cacheConnectionBody struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	Reasoning string `json:"reasoning,omitempty"`
}

func createCacheAPI(t *testing.T, ts *httptest.Server, body string) {
	t.Helper()
	res := doJSON(t, http.MethodPost, ts.URL+"/apis", body)
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create api status = %d", res.StatusCode)
	}
}

func createCacheConnection(t *testing.T, ts *httptest.Server, body string) {
	t.Helper()
	res := doJSON(t, http.MethodPost, ts.URL+"/connections", body)
	defer res.Body.Close()
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create connection status = %d", res.StatusCode)
	}
}

func getCacheGroups(t *testing.T, ts *httptest.Server) (cacheGroupsResponse, string) {
	t.Helper()
	res := doJSON(t, http.MethodGet, ts.URL+"/connections/cache-groups", "")
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read cache groups: %v", err)
	}
	if res.StatusCode != http.StatusOK {
		t.Fatalf("cache groups status = %d, body = %s", res.StatusCode, raw)
	}
	var body cacheGroupsResponse
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("decode cache groups: %v", err)
	}
	return body, string(raw)
}

func cacheConnections(group cacheGroupBody) []cacheConnectionBody {
	conns := make([]cacheConnectionBody, 0)
	for _, variant := range group.Variants {
		conns = append(conns, variant.Connections...)
	}
	return conns
}

func TestConnectionCacheGroupsSameKey(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	if r := doJSON(t, http.MethodPut, ts.URL+"/secrets/work",
		`{"value":"top-secret-value","account":"cacheaccount"}`); r.StatusCode != http.StatusNoContent {
		r.Body.Close()
		t.Fatalf("put secret status = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	createCacheAPI(t, ts, `{"name":"Cache API","connection":"https://cache.example/v1","protocol":"openai","config":{"secret_name":"work","auth_scheme":"none"}}`)
	createCacheConnection(t, ts, `{"name":"main","api_id":1,"config":{"model":"gpt-5","params":{"chat":{"temperature":0.2}}}}`)
	createCacheConnection(t, ts, `{"name":"warmer","api_id":1,"config":{"model":"gpt-5","params":{"chat":{"temperature":0.9}}}}`)

	body, raw := getCacheGroups(t, ts)
	if strings.Contains(raw, "top-secret-value") || strings.Contains(raw, "cacheaccount") {
		t.Fatalf("cache groups leaked a secret value or account: %s", raw)
	}
	if len(body.Groups) != 1 {
		t.Fatalf("groups = %d, want 1: %s", len(body.Groups), raw)
	}
	group := body.Groups[0]
	if !strings.HasPrefix(group.Key, "cg-") {
		t.Fatalf("group key = %q, want cg- prefix", group.Key)
	}
	if group.Endpoint != "https://cache.example/v1" || group.Provider != "openai" || group.Model != "gpt-5" {
		t.Fatalf("group base = %+v", group)
	}
	if len(group.Variants) != 1 {
		t.Fatalf("variants = %d, want 1 (sampling must not split)", len(group.Variants))
	}
	variant := group.Variants[0]
	if !strings.HasPrefix(variant.Key, "ck-") {
		t.Fatalf("variant key = %q, want ck- prefix", variant.Key)
	}
	if variant.Label != "default" {
		t.Fatalf("variant label = %q, want default", variant.Label)
	}
	if len(variant.Connections) != 2 {
		t.Fatalf("connections = %d, want 2", len(variant.Connections))
	}
	if variant.Connections[0].ID != 1 || variant.Connections[1].ID != 2 {
		t.Fatalf("connection ids = %+v", variant.Connections)
	}
}

func TestConnectionCacheGroupsSplitsReasoning(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	createCacheAPI(t, ts, `{"connection":"https://reason.example/v1","protocol":"openai","config":{"auth_scheme":"none"}}`)
	createCacheConnection(t, ts, `{"name":"default","api_id":1,"config":{"model":"gpt-5"}}`)
	createCacheConnection(t, ts, `{"name":"deep","api_id":1,"config":{"model":"gpt-5","params":{"chat":{"reasoning_effort":"high"}}}}`)

	body, _ := getCacheGroups(t, ts)
	if len(body.Groups) != 1 {
		t.Fatalf("groups = %d, want 1", len(body.Groups))
	}
	group := body.Groups[0]
	if len(group.Variants) != 2 {
		t.Fatalf("variants = %d, want 2", len(group.Variants))
	}
	if group.Variants[0].Label != "default" || len(group.Variants[0].Connections) != 1 {
		t.Fatalf("default variant = %+v", group.Variants[0])
	}
	if group.Variants[1].Label != "reasoning high" || len(group.Variants[1].Connections) != 1 {
		t.Fatalf("reasoning variant = %+v", group.Variants[1])
	}
	if group.Variants[0].Key == group.Variants[1].Key {
		t.Fatal("reasoning split reused the variant key")
	}
	if group.Variants[1].Connections[0].ID != 2 || group.Variants[1].Connections[0].Reasoning != "high" {
		t.Fatalf("reasoning connection = %+v", group.Variants[1].Connections[0])
	}
}

func TestConnectionCacheGroupsLabelsCombination(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	createCacheAPI(t, ts, `{"connection":"https://combo.example/v1","protocol":"openai","config":{"auth_scheme":"none"}}`)
	createCacheConnection(t, ts, `{"name":"combo","api_id":1,"provider":"pinned-provider","config":{"model":"gpt-5","provider_sticky":true,"provider_config":{"template":"x"},"params":{"chat":{"reasoning_effort":"high","request_json":{"seed_mode":true}}}}}`)

	body, raw := getCacheGroups(t, ts)
	if len(body.Groups) != 1 || len(body.Groups[0].Variants) != 1 {
		t.Fatalf("groups = %+v, want one single-connection group: %s", body.Groups, raw)
	}
	if got := body.Groups[0].Variants[0].Label; got != "reasoning high + router pinned + raw request override" {
		t.Fatalf("label = %q", got)
	}
}

func TestConnectionCacheGroupsSkipsUnresolved(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	createCacheAPI(t, ts, `{"connection":"https://valid.example/v1","protocol":"openai","config":{"auth_scheme":"none"}}`)
	createCacheAPI(t, ts, `{"connection":"https://ghost.example/v1","protocol":"openai","config":{"auth_scheme":"none"}}`)
	createCacheConnection(t, ts, `{"name":"valid","api_id":1,"config":{"model":"gpt-5"}}`)
	createCacheConnection(t, ts, `{"name":"ghost","api_id":2,"config":{"model":"gpt-5"}}`)
	// Point the ghost API at a secret that does not exist; the route must skip
	// that connection instead of failing the whole cache list.
	if _, err := deps.Store.UpdateAPI(context.Background(), 2, storage.APIRecord{
		Name: "ghost", Connection: "https://ghost.example/v1", API: "openai",
		Config: json.RawMessage(`{"secret_name":"missing","auth_scheme":"none"}`),
	}, ""); err != nil {
		t.Fatalf("break ghost api: %v", err)
	}

	body, raw := getCacheGroups(t, ts)
	if len(body.Groups) != 1 {
		t.Fatalf("groups = %d, want 1: %s", len(body.Groups), raw)
	}
	conns := cacheConnections(body.Groups[0])
	if len(conns) != 1 || conns[0].ID != 1 || conns[0].Name != "valid" {
		t.Fatalf("connections = %+v, want only the valid row", conns)
	}
}

func TestConnectionCacheGroupsExcludesImageOnly(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	createCacheAPI(t, ts, `{"connection":"https://image.example/v1","protocol":"openai","config":{"auth_scheme":"none"}}`)
	createCacheConnection(t, ts, `{"name":"text","api_id":1,"config":{"model":"gpt-5"}}`)
	createCacheConnection(t, ts, `{"name":"image","api_id":1,"type":"image","config":{"model":"gpt-5"}}`)

	body, raw := getCacheGroups(t, ts)
	if len(body.Groups) != 1 {
		t.Fatalf("groups = %d, want 1: %s", len(body.Groups), raw)
	}
	conns := cacheConnections(body.Groups[0])
	if len(conns) != 1 || conns[0].ID != 1 || conns[0].Type != "chat" {
		t.Fatalf("connections = %+v, image-only row must be excluded", conns)
	}
}

func TestConnectionCacheGroupsIncludesTextTypes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	createCacheAPI(t, ts, `{"connection":"https://text.example/v1","protocol":"openai","config":{"auth_scheme":"none"}}`)
	createCacheConnection(t, ts, `{"name":"vision","api_id":1,"type":"multimodal","config":{"model":"gpt-5","multimodal":{"image":true}}}`)
	createCacheConnection(t, ts, `{"name":"prompt","api_id":1,"type":"image_textgen","config":{"model":"gpt-5"}}`)

	body, raw := getCacheGroups(t, ts)
	if len(body.Groups) != 1 {
		t.Fatalf("groups = %d, want 1: %s", len(body.Groups), raw)
	}
	conns := cacheConnections(body.Groups[0])
	if len(conns) != 2 {
		t.Fatalf("connections = %d, want 2", len(conns))
	}
	types := map[string]bool{}
	for _, conn := range conns {
		types[conn.Type] = true
	}
	if !types["multimodal"] || !types["image_textgen"] {
		t.Fatalf("types = %v, want multimodal and image_textgen", types)
	}
}
