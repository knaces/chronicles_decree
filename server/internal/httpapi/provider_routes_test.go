package httpapi_test

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProviderRouteCoverage(t *testing.T) {
	var upstreamCalls int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls++
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/providers"):
			_, _ = io.WriteString(w, `{"data":[{"slug":"openai","name":"OpenAI"},{"slug":"anthropic","name":"Anthropic"}]}`)
		case strings.HasSuffix(r.URL.Path, "/models"):
			_, _ = io.WriteString(w, `{"data":[{"id":"prov-model","context_length":8192}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)

	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	h.setupAdmin(t, client)

	// Secret create/list.
	resp := h.jsonReq(t, client, http.MethodPut, "/secrets/prov-secret", map[string]any{
		"value": "sk-prov", "account": "work",
	})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodGet, "/secrets", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"name":"prov-secret"`) || strings.Contains(string(resp.Body), "sk-prov") {
		t.Fatalf("secrets listing = %s", resp.Body)
	}

	// API create; client endpoint mode is rejected; PATCH CAS behavior.
	resp = h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"protocol":        "openrouter",
		"base_url":        upstream.URL + "/api/v1",
		"endpoint_mode":   "client",
		"auth_mode":       "bearer",
		"max_concurrency": 2,
	})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"protocol":        "openrouter",
		"base_url":        upstream.URL + "/api/v1",
		"endpoint_mode":   "api",
		"auth_mode":       "bearer",
		"secret_name":     "prov-secret",
		"max_concurrency": 2,
	})
	resp.expect(t, http.StatusOK)
	var created struct {
		API struct {
			ID       string `json:"id"`
			Revision int64  `json:"revision"`
		} `json:"api"`
	}
	resp.decode(t, &created)
	apiID := created.API.ID

	resp = h.jsonReq(t, client, http.MethodPatch, "/apis/"+apiID, map[string]any{
		"expected_revision": created.API.Revision + 5,
		"max_concurrency":   3,
	})
	resp.expect(t, http.StatusConflict)
	var conflict struct {
		Code string `json:"code"`
	}
	resp.decode(t, &conflict)
	if conflict.Code != "conflict" {
		t.Fatalf("stale API patch code = %q body=%s", conflict.Code, resp.Body)
	}
	resp = h.jsonReq(t, client, http.MethodPatch, "/apis/"+apiID, map[string]any{
		"expected_revision": created.API.Revision,
		"max_concurrency":   3,
	})
	resp.expect(t, http.StatusOK)
	var patched struct {
		API struct {
			Revision       int64 `json:"revision"`
			MaxConcurrency int   `json:"max_concurrency"`
		} `json:"api"`
	}
	resp.decode(t, &patched)
	if patched.API.Revision != created.API.Revision+1 || patched.API.MaxConcurrency != 3 {
		t.Fatalf("patched API = %+v", patched.API)
	}

	// Connection create includes scroll strict validation and no cache_hints;
	// PATCH CAS.
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "prov-conn",
		"type":            "chat",
		"api_id":          apiID,
		"model":           "prov-model",
		"context_size":    8192,
		"max_concurrency": 1,
		"scroll":          map[string]any{"unknown": true},
	})
	resp.expect(t, http.StatusBadRequest)
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "prov-conn",
		"type":            "chat",
		"api_id":          apiID,
		"model":           "prov-model",
		"context_size":    8192,
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusOK)
	var connCreated struct {
		Connection struct {
			ID            string `json:"id"`
			Revision      int64  `json:"revision"`
			CacheIdentity string `json:"cache_identity"`
		} `json:"connection"`
	}
	resp.decode(t, &connCreated)
	connID := connCreated.Connection.ID
	if connCreated.Connection.CacheIdentity == "" {
		t.Fatalf("connection DTO missing cache_identity: %s", resp.Body)
	}
	createdIdentity := connCreated.Connection.CacheIdentity

	resp = h.jsonReq(t, client, http.MethodPatch, "/connections/"+connID, map[string]any{
		"expected_revision": connCreated.Connection.Revision + 2,
		"model":             "prov-model-2",
	})
	resp.expect(t, http.StatusConflict)
	resp = h.jsonReq(t, client, http.MethodPatch, "/connections/"+connID, map[string]any{
		"expected_revision": connCreated.Connection.Revision,
		"model":             "prov-model-2",
		"scroll":            map[string]any{"budget": map[string]any{"mode": "simple"}},
	})
	resp.expect(t, http.StatusOK)
	var connPatched struct {
		Connection struct {
			ID            string `json:"id"`
			Revision      int64  `json:"revision"`
			CacheIdentity string `json:"cache_identity"`
		} `json:"connection"`
	}
	resp.decode(t, &connPatched)
	if connPatched.Connection.CacheIdentity == "" || connPatched.Connection.CacheIdentity == createdIdentity {
		t.Fatalf("cache identity after model change = %q (was %q)", connPatched.Connection.CacheIdentity, createdIdentity)
	}
	// Same base/account/model/options yields the same cache identity; scroll
	// and concurrency never split the cache identity.
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "prov-conn-same-cache",
		"type":            "chat",
		"api_id":          apiID,
		"model":           "prov-model-2",
		"context_size":    4096,
		"max_concurrency": 4,
	})
	resp.expect(t, http.StatusOK)
	var connSame struct {
		Connection struct {
			ID            string `json:"id"`
			Revision      int64  `json:"revision"`
			CacheIdentity string `json:"cache_identity"`
		} `json:"connection"`
	}
	resp.decode(t, &connSame)
	if connSame.Connection.CacheIdentity != connPatched.Connection.CacheIdentity {
		t.Fatalf("same identity connections differ: %q vs %q", connSame.Connection.CacheIdentity, connPatched.Connection.CacheIdentity)
	}
	// A cache-affecting option variant yields a separate identity.
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "prov-conn-variant",
		"type":            "chat",
		"api_id":          apiID,
		"model":           "prov-model-2",
		"context_size":    4096,
		"max_concurrency": 1,
		"options":         map[string]any{"reasoning_effort": "high"},
	})
	resp.expect(t, http.StatusOK)
	var connVariant struct {
		Connection struct {
			ID            string `json:"id"`
			Revision      int64  `json:"revision"`
			CacheIdentity string `json:"cache_identity"`
		} `json:"connection"`
	}
	resp.decode(t, &connVariant)
	if connVariant.Connection.CacheIdentity == "" || connVariant.Connection.CacheIdentity == connPatched.Connection.CacheIdentity {
		t.Fatalf("variant identity = %q, want separate from %q", connVariant.Connection.CacheIdentity, connPatched.Connection.CacheIdentity)
	}

	// Models and providers routes surface upstream metadata.
	resp = h.jsonReq(t, client, http.MethodGet, "/apis/"+apiID+"/models", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"id":"prov-model"`) {
		t.Fatalf("models body = %s", resp.Body)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/apis/"+apiID+"/providers", nil)
	resp.expect(t, http.StatusOK)
	var providers struct {
		Providers []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"providers"`
	}
	resp.decode(t, &providers)
	if len(providers.Providers) != 2 || providers.Providers[0].ID != "anthropic" || providers.Providers[0].Name != "Anthropic" {
		t.Fatalf("providers = %+v", providers.Providers)
	}

	// Connection test probes the upstream health endpoint.
	resp = h.jsonReq(t, client, http.MethodPost, "/connections/"+connID+"/test", nil)
	resp.expect(t, http.StatusOK)
	var testResp struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	resp.decode(t, &testResp)
	if !testResp.OK || testResp.Error != "" {
		t.Fatalf("test response = %+v upstreamCalls=%d", testResp, upstreamCalls)
	}

	// Model lookup returns the stable lookup envelope.
	resp = h.jsonReq(t, client, http.MethodGet, "/models/lookup?provider=openai&model=missing", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"found":false`) {
		t.Fatalf("lookup body = %s", resp.Body)
	}

	// Tokens route resolves connection-specific tokenizer counts.
	resp = h.jsonReq(t, client, http.MethodPost, "/prompting/tokens", map[string]any{
		"connection_id": connID,
		"texts":         []string{"hello world"},
	})
	resp.expect(t, http.StatusOK)
	var tokens struct {
		Counts   []int  `json:"counts"`
		Encoding string `json:"encoding"`
	}
	resp.decode(t, &tokens)
	if len(tokens.Counts) != 1 || tokens.Counts[0] <= 0 || tokens.Encoding == "" {
		t.Fatalf("tokens response = %+v body=%s", tokens, resp.Body)
	}

	// Delete flows: connection deletes succeed, then API and secret delete.
	resp = h.jsonReq(t, client, http.MethodDelete, "/connections/"+connID, map[string]any{"expected_revision": 2})
	resp.expect(t, http.StatusOK)
	for _, extra := range []struct {
		id       string
		revision int64
	}{{connSame.Connection.ID, connSame.Connection.Revision}, {connVariant.Connection.ID, connVariant.Connection.Revision}} {
		resp = h.jsonReq(t, client, http.MethodDelete, "/connections/"+extra.id, map[string]any{"expected_revision": extra.revision})
		resp.expect(t, http.StatusOK)
	}
	resp = h.jsonReq(t, client, http.MethodDelete, "/apis/"+apiID, map[string]any{"expected_revision": patched.API.Revision})
	resp.expect(t, http.StatusOK)
	resp = h.jsonReq(t, client, http.MethodDelete, "/secrets/prov-secret", nil)
	resp.expect(t, http.StatusOK)
}

func TestHTTPErrorsNeverLogRawUpstreamBody(t *testing.T) {
	const marker = "HTTP_LOG_SENTINEL_BODY_445566"
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, nil))
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, "<html>"+marker+"</html>")
	}))
	t.Cleanup(upstream.Close)

	h := newHarness(t, harnessOptions{logger: logger})
	client := newJarClient(t)
	h.setupAdmin(t, client)
	resp := h.jsonReq(t, client, http.MethodPost, "/apis", map[string]any{
		"protocol":        "openai",
		"base_url":        upstream.URL,
		"endpoint_mode":   "api",
		"auth_mode":       "bearer",
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusOK)
	var created struct {
		API struct {
			ID string `json:"id"`
		} `json:"api"`
	}
	resp.decode(t, &created)
	resp = h.jsonReq(t, client, http.MethodPost, "/connections", map[string]any{
		"name":            "log-conn",
		"type":            "chat",
		"api_id":          created.API.ID,
		"model":           "gpt-test",
		"context_size":    8192,
		"max_concurrency": 1,
	})
	resp.expect(t, http.StatusOK)
	var conn struct {
		Connection struct {
			ID string `json:"id"`
		} `json:"connection"`
	}
	resp.decode(t, &conn)
	// Trigger an upstream error through connection test; the returned error
	// and edge logs must never contain raw upstream body text.
	testResp := h.jsonReq(t, client, http.MethodPost, "/connections/"+conn.Connection.ID+"/test", nil)
	testResp.expect(t, http.StatusOK)
	if strings.Contains(string(testResp.Body), marker) {
		t.Fatalf("edge response leaked raw upstream body: %s", testResp.Body)
	}
	if strings.Contains(logBuf.String(), marker) {
		t.Fatalf("edge log leaked raw upstream body: %s", logBuf.String())
	}
}
