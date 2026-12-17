package provider_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/storage"
)

func TestUpstreamErrorSanitizationInProvider(t *testing.T) {
	t.Parallel()
	const marker = "RAW_PROVIDER_SENTINEL_ABCDEF"
	env := newTestEnv(t, nil)
	ctx := context.Background()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = io.WriteString(w, "<html>"+marker+"</html>")
	}))
	t.Cleanup(srv.Close)
	conn := newOpenChatConnection(t, env, ctx, srv.URL, "", "")
	stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
		ConnectionID: conn.ID,
		Messages:     []api.Message{{Role: "user", Content: "hi"}},
	})
	if stream != nil {
		_ = stream.Close()
		t.Fatal("expected nil stream")
	}
	if !apperr.Is(err, apperr.CodeUpstream) {
		t.Fatalf("err = %v, want upstream", err)
	}
	ae, _ := apperr.From(err)
	if strings.Contains(err.Error(), marker) || strings.Contains(ae.Message, marker) {
		t.Fatalf("provider error leaked raw body: err=%v details=%+v", err, ae.Details)
	}
	if typ, ok := ae.Details["upstream_type"].(string); ok && strings.Contains(typ, marker) {
		t.Fatalf("provider error type leaked raw body: %q", typ)
	}
	blob, _ := json.Marshal(ae.Details)
	if strings.Contains(string(blob), marker) {
		t.Fatalf("details leaked raw body: %s", blob)
	}
}

func TestListAPIProvidersMetadataAndIdentityInvalidation(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var fetches atomic.Int32
	var mode atomic.Int32
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fetches.Add(1)
		if r.URL.Path != "/providers" && r.URL.Path != "/api/v1/providers" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if mode.Load() == 0 {
			_, _ = io.WriteString(w, `{"data":[{"slug":"openai","name":"OpenAI"},{"slug":"anthropic","name":"Anthropic"}]}`)
		} else {
			_, _ = io.WriteString(w, `{"data":[{"slug":"novita","name":"Novita"},
				{"slug":"moonshot","name":"Moonshot"}]}`)
		}
	})
	srvA := httptest.NewServer(handler)
	t.Cleanup(srvA.Close)
	srvB := httptest.NewServer(handler)
	t.Cleanup(srvB.Close)
	if _, err := env.sec.Set(ctx, "prov-key", "sk-1", "alpha"); err != nil {
		t.Fatal(err)
	}
	input := validAPIInput()
	input.Protocol = api.ProtocolOpenRouter
	input.BaseURL = srvA.URL + "/api/v1"
	input.SecretName = "prov-key"
	apiRow, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	got, err := env.m.ListAPIProviders(ctx, apiRow.ID)
	if err != nil || len(got) != 2 || got[0].ID != "anthropic" || got[0].Name != "Anthropic" || got[1].Name != "OpenAI" {
		t.Fatalf("providers = %+v err=%v", got, err)
	}
	if fetches.Load() != 1 {
		t.Fatalf("fetches = %d, want 1", fetches.Load())
	}
	// Cached refresh does not refetch.
	if _, err := env.m.ListAPIProviders(ctx, apiRow.ID); err != nil {
		t.Fatal(err)
	}
	if fetches.Load() != 1 {
		t.Fatalf("cached fetches = %d, want 1", fetches.Load())
	}
	// Base URL change invalidates via cache key.
	mode.Store(1)
	newBase := srvB.URL + "/api/v1"
	updated, err := env.m.UpdateAPI(ctx, apiRow.ID, apiRow.Revision, provider.APIPatch{BaseURL: &newBase})
	if err != nil {
		t.Fatalf("UpdateAPI base: %v", err)
	}
	got, err = env.m.ListAPIProviders(ctx, apiRow.ID)
	if err != nil || len(got) != 2 || got[0].ID != "moonshot" || got[1].ID != "novita" {
		t.Fatalf("after base change providers = %+v err=%v", got, err)
	}
	if fetches.Load() != 2 {
		t.Fatalf("fetches after base change = %d, want 2", fetches.Load())
	}
	// Secret account change invalidates via cache key.
	if _, err := env.sec.Set(ctx, "prov-key", "sk-2", "beta"); err != nil {
		t.Fatal(err)
	}
	got, err = env.m.ListAPIProviders(ctx, apiRow.ID)
	if err != nil || len(got) != 2 || fetches.Load() != 3 {
		t.Fatalf("after account change providers=%+v fetches=%d err=%v", got, fetches.Load(), err)
	}
	// Protocol change invalidates via cache key.
	proto := api.ProtocolNanoGPT
	if _, err := env.m.UpdateAPI(ctx, apiRow.ID, updated.Revision, provider.APIPatch{Protocol: &proto}); err != nil {
		t.Fatalf("UpdateAPI protocol: %v", err)
	}
	// NanoGPT has no model connection so no upstream path is issued (empty
	// catalog) and cache is keyed separately.
	got, err = env.m.ListAPIProviders(ctx, apiRow.ID)
	if err != nil || len(got) != 0 {
		t.Fatalf("after protocol change providers=%+v err=%v", got, err)
	}
}

func TestStoredClientEndpointModeFailsLoud(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatal(err)
	}
	conn, err := env.m.CreateConnection(ctx, validConnectionInput(apiRow.ID))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.ResolveConnection(ctx, conn.ID); err != nil {
		t.Fatalf("valid connection resolve: %v", err)
	}
	// Pre-1.0 schema/validation reject storing client mode: direct legacy
	// fixture write fails the schema constraint and runtime resolution rejects
	// any client-mode value explicitly.
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE api_config SET endpoint_mode = 'client' WHERE id = ?`, apiRow.ID)
		return err
	}); err == nil {
		t.Fatal("stored client endpoint mode accepted by schema")
	} else if !errors.Is(err, storage.ErrConstraint) {
		t.Fatalf("stored client endpoint update err = %v, want constraint", err)
	}
	// New writes with client mode reject validation.
	bad := validAPIInput()
	bad.EndpointMode = "client"
	if _, err := env.m.CreateAPI(ctx, bad); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("CreateAPI client err = %v, want validation", err)
	}
}

func TestNanoGPTProviderAvailabilityPreserved(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var providerFetches atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, "/api/models/") || !strings.HasSuffix(r.URL.Path, "/providers") {
			http.NotFound(w, r)
			return
		}
		providerFetches.Add(1)
		_, _ = io.WriteString(w, `{"supportsProviderSelection":true,"providers":[
			{"provider":"moonshot","available":true},{"provider":"deepinfra","available":false}]}`)
	}))
	t.Cleanup(srv.Close)
	input := validAPIInput()
	input.Protocol = api.ProtocolNanoGPT
	input.BaseURL = srv.URL + "/api/v1"
	apiRow, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Model = "moonshotai/kimi-k2.6"
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	got, err := env.m.ListAPIProviders(ctx, apiRow.ID)
	if err != nil || len(got) != 2 {
		t.Fatalf("providers=%+v err=%v", got, err)
	}
	if got[0].ID != "deepinfra" || got[0].Available == nil || *got[0].Available {
		t.Fatalf("deepinfra provider=%+v", got[0])
	}
	if got[1].ID != "moonshot" || got[1].Available == nil || !*got[1].Available {
		t.Fatalf("moonshot provider=%+v", got[1])
	}
	if providerFetches.Load() != 1 {
		t.Fatalf("fetches = %d, want 1", providerFetches.Load())
	}
	// Model change (NanoGPT catalog path is model-scoped) keys a new cache
	// entry and refetches.
	newModel := "deepinfra/other-model"
	if _, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Model: &newModel}); err != nil {
		t.Fatalf("UpdateConnection model: %v", err)
	}
	if got, err = env.m.ListAPIProviders(ctx, apiRow.ID); err != nil || len(got) != 2 {
		t.Fatalf("providers after model change=%+v err=%v", got, err)
	}
	if providerFetches.Load() != 2 {
		t.Fatalf("fetches after model change = %d, want 2", providerFetches.Load())
	}
}

func TestConcurrentReferenceGuardsStayConsistent(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("create api vs delete secret", func(t *testing.T) {
		env := newTestEnv(t, nil)
		env.sec.References = env.m
		for i := 0; i < 20; i++ {
			secret := "conc-secret-" + string(rune('a'+i))
			if _, err := env.sec.Set(ctx, secret, "sk-x", ""); err != nil {
				t.Fatalf("Set %s: %v", secret, err)
			}
			in := validAPIInput()
			in.SecretName = secret
			var wg sync.WaitGroup
			var createErr, deleteErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				_, createErr = env.m.CreateAPI(ctx, in)
			}()
			go func() {
				defer wg.Done()
				deleteErr = env.sec.Delete(ctx, secret, env.m)
			}()
			wg.Wait()
			apis, err := env.m.ListAPIs(ctx)
			if err != nil {
				t.Fatal(err)
			}
			secretExists := true
			if _, err := env.sec.Get(ctx, secret); apperr.Is(err, apperr.CodeNotFound) {
				secretExists = false
			}
			referencing := false
			for _, row := range apis {
				if row.SecretName == secret {
					referencing = true
				}
			}
			if referencing && !secretExists {
				t.Fatalf("iter %d: dangling API secret ref (createErr=%v deleteErr=%v)", i, createErr, deleteErr)
			}
			if secretExists && deleteErr == nil {
				t.Fatalf("iter %d: secret delete reported success but row remains", i)
			}
			// Clean up API rows for next iteration.
			for _, row := range apis {
				if row.SecretName == secret {
					if err := env.m.DeleteAPI(ctx, row.ID); err != nil {
						t.Fatalf("cleanup DeleteAPI: %v", err)
					}
				}
			}
			if !secretExists {
				continue
			}
			if err := env.sec.Delete(ctx, secret, env.m); err != nil {
				t.Fatalf("cleanup Delete secret: %v", err)
			}
		}
	})

	t.Run("create connection vs delete api", func(t *testing.T) {
		env := newTestEnv(t, nil)
		for i := 0; i < 20; i++ {
			apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
			if err != nil {
				t.Fatal(err)
			}
			connInput := validConnectionInput(apiRow.ID)
			var wg sync.WaitGroup
			var createErr, deleteErr error
			wg.Add(2)
			go func() {
				defer wg.Done()
				_, createErr = env.m.CreateConnection(ctx, connInput)
			}()
			go func() {
				defer wg.Done()
				deleteErr = env.m.DeleteAPI(ctx, apiRow.ID)
			}()
			wg.Wait()
			conns, err := env.m.ListConnections(ctx, apiRow.ID)
			if err != nil {
				t.Fatal(err)
			}
			apiExists := true
			if _, err := env.m.GetAPI(ctx, apiRow.ID); apperr.Is(err, apperr.CodeNotFound) {
				apiExists = false
			}
			if len(conns) > 0 && !apiExists {
				t.Fatalf("iter %d: dangling connection api ref (createErr=%v deleteErr=%v)", i, createErr, deleteErr)
			}
			for _, conn := range conns {
				if err := env.m.DeleteConnection(ctx, conn.ID); err != nil {
					t.Fatalf("cleanup DeleteConnection: %v", err)
				}
			}
			if apiExists {
				if err := env.m.DeleteAPI(ctx, apiRow.ID); err != nil {
					t.Fatalf("cleanup DeleteAPI: %v", err)
				}
			}
		}
	})
}

func TestConnectionScrollStrictWriteAndTypeSwitch(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatal(err)
	}
	badScroll := validConnectionInput(apiRow.ID)
	badScroll.Scroll = json.RawMessage(`{"unknown_field":true}`)
	if _, err := env.m.CreateConnection(ctx, badScroll); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid scroll create err = %v, want validation", err)
	}
	badBudget := validConnectionInput(apiRow.ID)
	badBudget.Scroll = json.RawMessage(`{"budget":{"mode":"simple","bogus":1}}`)
	if _, err := env.m.CreateConnection(ctx, badBudget); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid scroll budget create err = %v, want validation", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Options = json.RawMessage(`{"temperature":0.5}`)
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{
		Scroll: json.RawMessage(`{"cache":{"ttl_secs":"nope"}}`),
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid scroll update err = %v, want validation", err)
	}
	// Type switch without explicit options fails loudly.
	imageType := "image"
	if _, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{
		Type: &imageType,
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("type switch without options err = %v, want validation", err)
	}
	// Type switch with explicit valid image options succeeds.
	switched, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{
		Type:    &imageType,
		Options: json.RawMessage(`{"width":256,"height":256}`),
	})
	if err != nil {
		t.Fatalf("type switch with options: %v", err)
	}
	if switched.Type != "image" {
		t.Fatalf("switched type = %q", switched.Type)
	}
	opts, _ := switched.Options.(map[string]any)
	if opts["width"] != float64(256) || opts["height"] != float64(256) {
		t.Fatalf("switched options = %v", opts)
	}
}

func TestImageOptionsNAndExplicitZeroOverrides(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	run := func(t *testing.T, connOpts string, req provider.GenerateImageRequest) map[string]any {
		t.Helper()
		env := newTestEnv(t, nil)
		var got map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got = nil
			_ = json.NewDecoder(r.Body).Decode(&got)
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testPNGBase64+`"}]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "image", connOpts)
		req.ConnectionID = conn.ID
		req.Prompt = "cat"
		if _, err := env.m.GenerateImage(ctx, req); err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		return got
	}

	t.Run("stored n cfg seed honored", func(t *testing.T) {
		got := run(t, `{"n":3,"cfg":7.5,"seed":42}`, provider.GenerateImageRequest{})
		if got["n"] != float64(3) || got["cfg_scale"] != float64(7.5) || got["seed"] != float64(42) {
			t.Fatalf("body = %v", got)
		}
	})

	t.Run("explicit zero cfg and seed override stored values", func(t *testing.T) {
		got := run(t, `{"n":2,"cfg":7.5,"seed":42}`, provider.GenerateImageRequest{
			CFG:  float64Ptr(0),
			Seed: int64Ptr(0),
		})
		if got["n"] != float64(2) || got["cfg_scale"] != float64(0) || got["seed"] != float64(0) {
			t.Fatalf("body = %v", got)
		}
	})

	t.Run("stored explicit zero cfg and seed emitted", func(t *testing.T) {
		got := run(t, `{"cfg":0,"seed":0}`, provider.GenerateImageRequest{})
		if got["cfg_scale"] != float64(0) || got["seed"] != float64(0) {
			t.Fatalf("body = %v", got)
		}
	})

	t.Run("native chat keeps n=1", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var got map[string]any
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			got = nil
			_ = json.NewDecoder(r.Body).Decode(&got)
			_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"data:image/png;base64,`+testPNGBase64+`"}}]}`)
		}))
		t.Cleanup(srv.Close)
		conn := newImageTestConnection(t, env, ctx, srv.URL, "chat", "")
		if _, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{
			ConnectionID: conn.ID, Prompt: "cat",
		}); err != nil {
			t.Fatalf("GenerateImage: %v", err)
		}
		if got["n"] != float64(1) {
			t.Fatalf("native n = %v", got["n"])
		}
	})
}

func TestImageOptionsValidationAndMalformedN(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	apiRow, _ := env.m.CreateAPI(ctx, validAPIInput())
	for _, raw := range []string{
		`{"n":0}`,
		`{"n":-1}`,
		`{"min_p":2}`,
		`{"cfg":-1}`,
	} {
		in := validConnectionInput(apiRow.ID)
		in.Type = "image"
		in.Options = json.RawMessage(raw)
		if _, err := env.m.CreateConnection(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("image options %s err = %v, want validation", raw, err)
		}
	}
	for _, raw := range []string{`{"min_p":-1}`, `{"top_a":2}`, `{"repetition_penalty":-1}`} {
		in := validConnectionInput(apiRow.ID)
		in.Options = json.RawMessage(raw)
		if _, err := env.m.CreateConnection(ctx, in); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("chat options %s err = %v, want validation", raw, err)
		}
	}
	// Malformed image parse error is typed.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, `{not json`)
	}))
	t.Cleanup(srv.Close)
	conn := newImageTestConnection(t, env, ctx, srv.URL, "image", "")
	_, err := env.m.GenerateImage(ctx, provider.GenerateImageRequest{ConnectionID: conn.ID, Prompt: "x"})
	var ue *api.UpstreamError
	if !errors.As(err, &ue) && !apperr.Is(err, apperr.CodeUpstream) {
		t.Fatalf("malformed image response err = %v", err)
	}
}
