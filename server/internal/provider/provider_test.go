package provider_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/tokenizer"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Unix(1700000000, 0).UTC()}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

type testEnv struct {
	db     *storage.DB
	sec    *secrets.Manager
	models *modelinfo.Service
	m      *provider.Manager
	clock  *fakeClock
	dir    string
}

func newTestEnv(t *testing.T, modelCache map[string]map[string]any) *testEnv {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	db, err := storage.Open(ctx, filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Errorf("db.Close: %v", err)
		}
	})
	clock := newFakeClock()
	sec, err := secrets.New(db, filepath.Join(dir, "secret.key"), clock.Now)
	if err != nil {
		t.Fatalf("secrets.New: %v", err)
	}
	if modelCache != nil {
		cacheDir := filepath.Join(dir, "cache", "modelinfo")
		if err := os.MkdirAll(cacheDir, 0o755); err != nil {
			t.Fatal(err)
		}
		payload := map[string]any{
			"version":    modelinfo.CacheVersion,
			"source":     "test",
			"fetched_at": clock.Now().Unix(),
			"models":     modelCache,
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(cacheDir, "litellm.json"), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	models := modelinfo.New(dir, &http.Client{Timeout: 5 * time.Second}, clock.Now)
	tok := tokenizer.NewFactory()
	m := provider.New(db, sec, api.DefaultRegistry(), models, tok, clock.Now)
	return &testEnv{db: db, sec: sec, models: models, m: m, clock: clock, dir: dir}
}

func float64Ptr(v float64) *float64 { return &v }
func int64Ptr(v int64) *int64       { return &v }

func validAPIInput() provider.APIInput {
	return provider.APIInput{
		Name:           "Test API",
		Protocol:       api.ProtocolOpenAI,
		BaseURL:        "https://api.example.test/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		MaxConcurrency: 2,
	}
}

func validConnectionInput(apiID string) provider.ConnectionInput {
	return provider.ConnectionInput{
		Name:           "main",
		Type:           "chat",
		APIID:          apiID,
		Model:          "gpt-4o",
		Tokenizer:      "rune",
		ContextSize:    8192,
		MaxConcurrency: 1,
	}
}

func TestAPIValidationAndClosedProtocol(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()

	bad := []struct {
		name string
		in   provider.APIInput
	}{
		{"empty name", func() provider.APIInput { a := validAPIInput(); a.Name = ""; return a }()},
		{"whitespace name", func() provider.APIInput { a := validAPIInput(); a.Name = " \t "; return a }()},
		{"unknown protocol", func() provider.APIInput { a := validAPIInput(); a.Protocol = "bogus"; return a }()},
		{"bad base url", func() provider.APIInput { a := validAPIInput(); a.BaseURL = "not-a-url"; return a }()},
		{"fixed missing host", func() provider.APIInput {
			a := validAPIInput()
			a.EndpointMode = "fixed"
			a.FixedPort = 1234
			return a
		}()},
		{"fixed missing port", func() provider.APIInput {
			a := validAPIInput()
			a.EndpointMode = "fixed"
			a.FixedHost = "127.0.0.1"
			return a
		}()},
		{"unknown endpoint mode", func() provider.APIInput { a := validAPIInput(); a.EndpointMode = "bridge"; return a }()},
		{"unknown auth mode", func() provider.APIInput { a := validAPIInput(); a.AuthMode = "none"; return a }()},
		{"header auth missing header", func() provider.APIInput { a := validAPIInput(); a.AuthMode = "header"; return a }()},
		{"header auth forbidden header", func() provider.APIInput {
			a := validAPIInput()
			a.AuthMode = "header"
			a.AuthHeader = "Host"
			return a
		}()},
		{"unknown secret", func() provider.APIInput { a := validAPIInput(); a.SecretName = "missing"; return a }()},
		{"forbidden extra header", func() provider.APIInput {
			a := validAPIInput()
			a.ExtraHeaders = map[string]string{"Host": "evil"}
			return a
		}()},
		{"invalid extra header value", func() provider.APIInput {
			a := validAPIInput()
			a.ExtraHeaders = map[string]string{"X-Test": "a\r\nb"}
			return a
		}()},
		{"negative concurrency", func() provider.APIInput { a := validAPIInput(); a.MaxConcurrency = -1; return a }()},
	}
	for _, tc := range bad {
		if _, err := env.m.CreateAPI(ctx, tc.in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s: err = %v, want validation", tc.name, err)
		}
	}
	// Required name validation reports the missing field clearly.
	for _, rawName := range []string{"", " \t "} {
		missingName := validAPIInput()
		missingName.Name = rawName
		_, err := env.m.CreateAPI(ctx, missingName)
		ae, ok := apperr.From(err)
		if !ok || !apperr.Is(err, apperr.CodeValidation) || ae.Message != "name is required" || ae.Details["detail"] != "name" {
			t.Fatalf("create name %q err = %v, want validation name is required", rawName, err)
		}
	}

	fixed := validAPIInput()
	fixed.EndpointMode = "fixed"
	fixed.FixedHost = "127.0.0.1"
	fixed.FixedPort = 5001
	if _, err := env.m.CreateAPI(ctx, fixed); err != nil {
		t.Fatalf("fixed api: %v", err)
	}
	client := validAPIInput()
	client.EndpointMode = "client"
	if _, err := env.m.CreateAPI(ctx, client); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("client api err = %v, want validation", err)
	}
	header := validAPIInput()
	header.Name = "  Header API  "
	header.AuthMode = "header"
	header.AuthHeader = "X-Api-Key"
	header.ExtraHeaders = map[string]string{"X-Trace": "1"}
	created, err := env.m.CreateAPI(ctx, header)
	if err != nil {
		t.Fatalf("header api: %v", err)
	}
	if created.ID == "" || created.Name != "Header API" || created.Revision != 1 || created.CreatedAt == 0 || created.CreatedAt != created.UpdatedAt {
		t.Fatalf("created api = %+v", created)
	}
	if created.AuthHeader != "X-Api-Key" || created.ExtraHeaders["X-Trace"] != "1" {
		t.Fatalf("created api fields = %+v", created)
	}
	// Unknown stored protocol never falls back on read paths.
	if _, err := env.m.CreateAPI(ctx, provider.APIInput{
		Name: "Bogus API", Protocol: "bogus", EndpointMode: "api", BaseURL: "https://api.example.test/v1",
		AuthMode: "bearer", MaxConcurrency: 1,
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown protocol write err = %v", err)
	}
}

func TestConnectionValidationOptionsAndMerge(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}

	missingAPI := validConnectionInput("missing-api")
	if _, err := env.m.CreateConnection(ctx, missingAPI); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing api err = %v", err)
	}
	badType := validConnectionInput(apiRow.ID)
	badType.Type = "video"
	if _, err := env.m.CreateConnection(ctx, badType); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad type err = %v", err)
	}
	zeroContext := validConnectionInput(apiRow.ID)
	zeroContext.ContextSize = 0
	if _, err := env.m.CreateConnection(ctx, zeroContext); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("zero context err = %v", err)
	}
	emptyModel := validConnectionInput(apiRow.ID)
	emptyModel.Model = "  "
	if _, err := env.m.CreateConnection(ctx, emptyModel); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty model err = %v", err)
	}
	badTokenizer := validConnectionInput(apiRow.ID)
	badTokenizer.Tokenizer = "bad tokenizer!"
	if _, err := env.m.CreateConnection(ctx, badTokenizer); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("bad tokenizer err = %v", err)
	}
	badConcurrency := validConnectionInput(apiRow.ID)
	badConcurrency.MaxConcurrency = -1
	if _, err := env.m.CreateConnection(ctx, badConcurrency); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("negative concurrency err = %v", err)
	}
	badHeader := validConnectionInput(apiRow.ID)
	badHeader.ExtraHeaders = map[string]string{"Connection": "close"}
	if _, err := env.m.CreateConnection(ctx, badHeader); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("forbidden header err = %v", err)
	}
	badOptions := validConnectionInput(apiRow.ID)
	badOptions.Options = json.RawMessage(`{"unknown_knob":1}`)
	if _, err := env.m.CreateConnection(ctx, badOptions); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown option err = %v", err)
	}
	badRange := validConnectionInput(apiRow.ID)
	badRange.Options = json.RawMessage(`{"temperature":5}`)
	if _, err := env.m.CreateConnection(ctx, badRange); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("temperature range err = %v", err)
	}
	badExtra := validConnectionInput(apiRow.ID)
	badExtra.Options = json.RawMessage(`{"extra_params":[1,2]}`)
	if _, err := env.m.CreateConnection(ctx, badExtra); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("extra_params array err = %v", err)
	}
	badProviderConfig := validConnectionInput(apiRow.ID)
	badProviderConfig.ProviderConfig = json.RawMessage(`{"unknown":true}`)
	if _, err := env.m.CreateConnection(ctx, badProviderConfig); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("provider config unknown err = %v", err)
	}
	badScroll := validConnectionInput(apiRow.ID)
	badScroll.Scroll = json.RawMessage(`["not","object"]`)
	if _, err := env.m.CreateConnection(ctx, badScroll); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("scroll array err = %v", err)
	}
	badParty := validConnectionInput(apiRow.ID)
	badParty.Party = json.RawMessage(`"string"`)
	if _, err := env.m.CreateConnection(ctx, badParty); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("party non-object err = %v", err)
	}
	// max_tokens / max_completion_tokens merge to one canonical cap.
	merged := validConnectionInput(apiRow.ID)
	merged.Options = json.RawMessage(`{"max_tokens":100,"max_completion_tokens":250,"temperature":0.5,"reasoning_effort":"high","min_p":0.1,"top_a":0.2,"repetition_penalty":1.1}`)
	merged.ProviderConfig = json.RawMessage(`{"order":["novita"],"allow_fallbacks":false}`)
	merged.Scroll = json.RawMessage(`{"budget":{"mode":"simple"}}`)
	merged.Party = json.RawMessage(`{"specialize":true,"max_window":4096}`)
	merged.ExtraHeaders = map[string]string{"X-Conn": "yes"}
	conn, err := env.m.CreateConnection(ctx, merged)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	opts, ok := conn.Options.(map[string]any)
	if !ok {
		t.Fatalf("options type = %T", conn.Options)
	}
	if opts["max_tokens"] != 250 {
		t.Fatalf("merged max_tokens = %v, want 250", opts["max_tokens"])
	}
	if _, exists := opts["max_completion_tokens"]; exists {
		t.Fatalf("max_completion_tokens not cleared: %v", opts)
	}
	got, err := env.m.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("GetConnection: %v", err)
	}
	gotOpts, _ := got.Options.(map[string]any)
	if gotOpts["max_tokens"] != float64(250) || gotOpts["temperature"] != 0.5 || gotOpts["reasoning_effort"] != "high" ||
		gotOpts["min_p"] != 0.1 || gotOpts["top_a"] != 0.2 || gotOpts["repetition_penalty"] != 1.1 {
		t.Fatalf("stored options = %v", gotOpts)
	}
	if len(got.ProviderConfig.Order) != 1 || got.ProviderConfig.Order[0] != "novita" ||
		got.ProviderConfig.AllowFallbacks == nil || *got.ProviderConfig.AllowFallbacks {
		t.Fatalf("stored provider config = %+v", got.ProviderConfig)
	}
	if got.Scroll["budget"] == nil {
		t.Fatalf("scroll raw shape lost: %v", got.Scroll)
	}
	if got.Party["specialize"] != true || got.Party["max_window"] != nil {
		t.Fatalf("party shape lost: %v", got.Party)
	}

	// Update options replaces canonical options; CAS mismatch returns current.
	onlyCompletion := validConnectionInput(apiRow.ID)
	onlyCompletion.Options = json.RawMessage(`{"max_completion_tokens":128}`)
	onlyConn, err := env.m.CreateConnection(ctx, onlyCompletion)
	if err != nil {
		t.Fatalf("CreateConnection only completion: %v", err)
	}
	onlyOpts, _ := onlyConn.Options.(map[string]any)
	if onlyOpts["max_tokens"] != 128 {
		t.Fatalf("only completion max_tokens = %v", onlyOpts["max_tokens"])
	}
	if _, exists := onlyOpts["max_completion_tokens"]; exists {
		t.Fatalf("only completion duplicate kept: %v", onlyOpts)
	}
	_, err = env.m.UpdateConnection(ctx, conn.ID, conn.Revision+5, provider.ConnectionPatch{})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale update err = %v, want conflict", err)
	}
	ae, _ := apperr.From(err)
	current, ok := ae.Details["current"].(provider.Connection)
	if !ok || current.ID != conn.ID || current.Revision != conn.Revision {
		t.Fatalf("conflict current = %#v", ae.Details["current"])
	}
	newModel := "gpt-4o-mini"
	updated, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{
		Model:   &newModel,
		Options: json.RawMessage(`{"temperature":0.2,"max_tokens":64}`),
		Scroll:  json.RawMessage(`{"budget":{"mode":"advanced"}}`),
	})
	if err != nil {
		t.Fatalf("UpdateConnection: %v", err)
	}
	if updated.Revision != conn.Revision+1 || updated.Model != newModel {
		t.Fatalf("updated = %+v", updated)
	}
	updatedOpts, _ := updated.Options.(map[string]any)
	if updatedOpts["max_tokens"] != float64(64) || updatedOpts["temperature"] != 0.2 {
		t.Fatalf("updated options = %v", updatedOpts)
	}
	// Clear scroll with null raw.
	cleared, err := env.m.UpdateConnection(ctx, conn.ID, updated.Revision, provider.ConnectionPatch{
		Scroll: json.RawMessage(`null`),
	})
	if err != nil {
		t.Fatalf("clear scroll: %v", err)
	}
	if len(cleared.Scroll) != 0 {
		t.Fatalf("scroll not cleared: %v", cleared.Scroll)
	}
	if err := env.m.DeleteConnection(ctx, conn.ID); err != nil {
		t.Fatalf("DeleteConnection: %v", err)
	}
	if _, err := env.m.GetConnection(ctx, conn.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleted connection get err = %v", err)
	}
}

func TestApiCRUDCASDeleteGuardsAndSecrets(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	if _, err := env.sec.Set(ctx, "api-key", "sk-super-secret", "work"); err != nil {
		t.Fatalf("secret Set: %v", err)
	}
	input := validAPIInput()
	input.Name = "  Primary API  "
	input.SecretName = "api-key"
	input.ExtraHeaders = map[string]string{"X-Org": "acme"}
	created, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	if created.Name != "Primary API" {
		t.Fatalf("created api name = %q, want trimmed", created.Name)
	}
	conn, err := env.m.CreateConnection(ctx, validConnectionInput(created.ID))
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}

	// Secret reference guard through provider manager.
	referenced, err := env.m.SecretReferenced(ctx, "api-key")
	if err != nil || !referenced {
		t.Fatalf("SecretReferenced = %v %v", referenced, err)
	}
	env.sec.References = env.m
	if err := env.sec.Delete(ctx, "api-key", nil); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("referenced secret delete err = %v, want conflict", err)
	}

	// API list never contains secret plaintext.
	apis, err := env.m.ListAPIs(ctx)
	if err != nil || len(apis) != 1 || apis[0].Name != "Primary API" {
		t.Fatalf("ListAPIs = %+v %v", apis, err)
	}
	blob, _ := json.Marshal(apis)
	if strings.Contains(string(blob), "sk-super-secret") {
		t.Fatalf("secret plaintext leaked in API listing: %s", blob)
	}
	conns, err := env.m.ListConnections(ctx, created.ID)
	if err != nil || len(conns) != 1 || conns[0].ID != conn.ID {
		t.Fatalf("ListConnections = %+v %v", conns, err)
	}

	// API update stale CAS carries current row.
	_, err = env.m.UpdateAPI(ctx, created.ID, created.Revision+3, provider.APIPatch{})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale API update err = %v", err)
	}
	ae, _ := apperr.From(err)
	current, ok := ae.Details["current"].(provider.API)
	if !ok || current.ID != created.ID || current.Revision != created.Revision {
		t.Fatalf("conflict current = %#v", ae.Details["current"])
	}
	newBase := "https://api.example.test/v2/"
	updated, err := env.m.UpdateAPI(ctx, created.ID, created.Revision, provider.APIPatch{BaseURL: &newBase})
	if err != nil {
		t.Fatalf("UpdateAPI: %v", err)
	}
	if updated.Revision != created.Revision+1 || updated.BaseURL != newBase {
		t.Fatalf("updated api = %+v", updated)
	}
	// Omitted name in a patch preserves the stored name.
	if updated.Name != "Primary API" {
		t.Fatalf("patch without name changed name = %q", updated.Name)
	}
	blankName := " \t "
	if _, err := env.m.UpdateAPI(ctx, created.ID, updated.Revision, provider.APIPatch{Name: &blankName}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("blank name patch err = %v, want validation", err)
	}
	renamed := "  Renamed API  "
	renamedRow, err := env.m.UpdateAPI(ctx, created.ID, updated.Revision, provider.APIPatch{Name: &renamed})
	if err != nil {
		t.Fatalf("rename api: %v", err)
	}
	if renamedRow.Name != "Renamed API" || renamedRow.Revision != updated.Revision+1 {
		t.Fatalf("renamed api = %+v", renamedRow)
	}
	reloaded, err := env.m.GetAPI(ctx, created.ID)
	if err != nil || reloaded.Name != "Renamed API" {
		t.Fatalf("GetAPI after rename = %+v %v", reloaded, err)
	}

	// API delete blocked while connection references it.
	if err := env.m.DeleteAPI(ctx, created.ID); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("referenced API delete err = %v, want conflict", err)
	}
	if err := env.m.DeleteAPIWithRevision(ctx, created.ID, updated.Revision); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("referenced API delete with revision err = %v, want conflict", err)
	}
	// Unlink secret then delete secret succeeds.
	empty := ""
	unlinked, err := env.m.UpdateAPI(ctx, created.ID, renamedRow.Revision, provider.APIPatch{SecretName: &empty})
	if err != nil {
		t.Fatalf("unlink secret: %v", err)
	}
	if unlinked.SecretName != "" || unlinked.Name != "Renamed API" {
		t.Fatalf("unlink secret api = %+v", unlinked)
	}
	if referenced, _ := env.m.SecretReferenced(ctx, "api-key"); referenced {
		t.Fatal("secret still referenced after unlink")
	}
	if err := env.sec.Delete(ctx, "api-key", env.m); err != nil {
		t.Fatalf("unreferenced secret delete: %v", err)
	}

	// Delete connection, then API delete with revision succeeds.
	if err := env.m.DeleteConnectionWithRevision(ctx, conn.ID, conn.Revision); err != nil {
		t.Fatalf("DeleteConnectionWithRevision: %v", err)
	}
	if err := env.m.DeleteAPIWithRevision(ctx, created.ID, unlinked.Revision); err != nil {
		t.Fatalf("DeleteAPIWithRevision: %v", err)
	}
	if _, err := env.m.GetAPI(ctx, created.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("deleted API get err = %v", err)
	}
	if err := env.m.DeleteAPI(ctx, created.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing API delete err = %v", err)
	}
}

func TestProviderIdentityKey(t *testing.T) {
	t.Parallel()
	apiRow := provider.API{
		ID: "a1", Protocol: api.ProtocolOpenRouter,
		BaseURL: "https://openrouter.ai/api/v1/", EndpointMode: "api",
		MaxConcurrency: 4, Revision: 1,
	}
	conn := provider.Connection{
		ID: "c1", Name: "first", Type: "chat", APIID: "a1", Model: "openai/gpt-4o",
		ContextSize: 8192, MaxConcurrency: 2,
		Options: map[string]any{
			"temperature": 0.7, "top_p": 0.9, "top_k": 40, "max_tokens": 1000,
			"seed": 42, "stop": []string{"STOP"},
			"reasoning_effort": "high",
		},
		ProviderConfig: provider.ProviderConfig{Order: []string{"novita"}},
	}

	base := provider.ProviderIdentityKey(apiRow, conn, "work")

	// Sampling-only changes do not split; connection id/name do not split.
	sampling := conn
	sampling.ID = "c2"
	sampling.Name = "renamed"
	sampling.Options = map[string]any{
		"temperature": 0.1, "top_p": 0.2, "top_k": 10, "max_tokens": 2048,
		"frequency_penalty": 0.5, "presence_penalty": -0.5, "min_p": 0.05,
		"seed": 7, "stop": []string{"END"},
		"reasoning_effort": "high",
	}
	if key := provider.ProviderIdentityKey(apiRow, sampling, "work"); key != base {
		t.Fatalf("sampling-only change split identity: %s vs %s", key, base)
	}
	// Trailing slash normalization: same base URL without slash.
	apiNoSlash := apiRow
	apiNoSlash.BaseURL = "https://openrouter.ai/api/v1"
	if key := provider.ProviderIdentityKey(apiNoSlash, conn, "work"); key != base {
		t.Fatalf("trailing slash split identity: %s vs %s", key, base)
	}

	// Reasoning/effort/thinking flags split.
	reasoning := conn
	reasoning.Options = map[string]any{"reasoning_effort": "low"}
	if key := provider.ProviderIdentityKey(apiRow, reasoning, "work"); key == base {
		t.Fatal("reasoning_effort change did not split identity")
	}
	thinking := conn
	thinking.Options = map[string]any{"reasoning_effort": "high", "thinking": true}
	if key := provider.ProviderIdentityKey(apiRow, thinking, "work"); key == base {
		t.Fatal("thinking flag did not split identity")
	}
	extraEffort := conn
	extraEffort.Options = map[string]any{
		"reasoning_effort": "high",
		"extra_params":     map[string]any{"verbosity": "low", "effort": "max"},
	}
	if key := provider.ProviderIdentityKey(apiRow, extraEffort, "work"); key == base {
		t.Fatal("extra_params effort/verbosity did not split identity")
	}

	// Routing change splits; revert restores.
	routed := conn
	routed.ProviderConfig = provider.ProviderConfig{Order: []string{"together"}}
	if key := provider.ProviderIdentityKey(apiRow, routed, "work"); key == base {
		t.Fatal("routing change did not split identity")
	}
	if key := provider.ProviderIdentityKey(apiRow, conn, "work"); key != base {
		t.Fatal("identity did not restore after revert")
	}
	// Secret account, model, protocol, base URL split.
	if key := provider.ProviderIdentityKey(apiRow, conn, "other"); key == base {
		t.Fatal("secret account change did not split identity")
	}
	otherModel := conn
	otherModel.Model = "openai/gpt-4o-mini"
	if key := provider.ProviderIdentityKey(apiRow, otherModel, "work"); key == base {
		t.Fatal("model change did not split identity")
	}
	// Fixed endpoint base form.
	fixed := apiRow
	fixed.EndpointMode = "fixed"
	fixed.FixedHost = "127.0.0.1"
	fixed.FixedPort = 5001
	fixedKey := provider.ProviderIdentityKey(fixed, conn, "work")
	fixed.FixedHost = "other-host"
	if key := provider.ProviderIdentityKey(fixed, conn, "work"); key == fixedKey {
		t.Fatal("fixed host change did not split identity")
	}
	fixed.FixedHost = "127.0.0.1"
	fixed.FixedPort = 6002
	if key := provider.ProviderIdentityKey(fixed, conn, "work"); key == fixedKey {
		t.Fatal("fixed port change did not split identity")
	}
	// Protocol splits identity.
	otherProtocol := apiRow
	otherProtocol.Protocol = api.ProtocolOpenAI
	if key := provider.ProviderIdentityKey(otherProtocol, conn, "work"); key == base {
		t.Fatal("protocol change did not split identity")
	}
	// Non-identity fields never split: row id/name/context/concurrency/scroll/
	// headers and non-reasoning extra_params.
	nonIdentity := conn
	nonIdentity.ID = "c-other"
	nonIdentity.Name = "renamed"
	nonIdentity.ContextSize = 4096
	nonIdentity.MaxConcurrency = 9
	nonIdentity.Scroll = map[string]any{"budget": map[string]any{"mode": "advanced"}}
	nonIdentity.ExtraHeaders = map[string]string{"X-Test": "1"}
	nonIdentity.Options = map[string]any{
		"reasoning_effort": "high",
		"extra_params":     map[string]any{"top_k": 20, "custom_flag": true},
	}
	if key := provider.ProviderIdentityKey(apiRow, nonIdentity, "work"); key != base {
		t.Fatalf("non-identity fields split identity: %s vs %s", key, base)
	}
}

// One header has one stored name on every way in, so a list cannot hold it twice
// and the connection's value replaces the API's.
func TestExtraHeadersAreStoredUnderOneName(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	twice := map[string]string{"X-Title": "a", "x-title": "b"}
	refused := func(what string, err error) {
		t.Helper()
		if !apperr.Is(err, apperr.CodeValidation) || !strings.Contains(err.Error(), "given twice") {
			t.Errorf("%s with one header twice = %v, want a validation error", what, err)
		}
	}

	in := validAPIInput()
	in.ExtraHeaders = twice
	_, err := env.m.CreateAPI(ctx, in)
	refused("create API", err)
	in.ExtraHeaders = map[string]string{"x-title": "api", "X-OTHER": "kept"}
	row, err := env.m.CreateAPI(ctx, in)
	if err != nil || !reflect.DeepEqual(row.ExtraHeaders, map[string]string{"X-Title": "api", "X-Other": "kept"}) {
		t.Fatalf("API headers = %v, %v", row.ExtraHeaders, err)
	}
	_, err = env.m.UpdateAPI(ctx, row.ID, row.Revision, provider.APIPatch{ExtraHeaders: twice})
	refused("update API", err)

	connIn := validConnectionInput(row.ID)
	connIn.ExtraHeaders = twice
	_, err = env.m.CreateConnection(ctx, connIn)
	refused("create connection", err)
	connIn.ExtraHeaders = map[string]string{"X-TITLE": "connection", "x-api-key": "sk-headersecret123456"}
	conn, err := env.m.CreateConnection(ctx, connIn)
	if err != nil {
		t.Fatal(err)
	}
	_, err = env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{ExtraHeaders: twice})
	refused("update connection", err)
	snap, err := env.m.ResolveConnection(ctx, conn.ID)
	want := map[string]string{"X-Title": "connection", "X-Other": "kept", "X-Api-Key": "sk-headersecret123456"}
	if err != nil || !reflect.DeepEqual(snap.ExtraHeaders, want) {
		t.Fatalf("sent headers = %v, %v; want %v", snap.ExtraHeaders, err, want)
	}

	file, err := env.m.ExportConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	file.ExtraHeaders = twice
	_, err = env.m.PrepareImport(ctx, file)
	refused("import", err)
	// A file may spell the left-out header in its own way.
	file.ExtraHeaders, file.Omitted = map[string]string{"x-title": "file"}, []string{"extra_headers.x-api-KEY"}
	prepared, err := env.m.PrepareImport(ctx, file)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := env.m.ImportTx(ctx, tx, prepared, library.ModeOverwrite)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	conn, err = env.m.GetConnection(ctx, conn.ID)
	want = map[string]string{"X-Title": "file", "X-Api-Key": "sk-headersecret123456"}
	if err != nil || !reflect.DeepEqual(conn.ExtraHeaders, want) {
		t.Fatalf("overwritten headers = %v, %v; want %v", conn.ExtraHeaders, err, want)
	}
}

func TestSnapshotExcludesSecretPlaintext(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	const plaintext = "sk-live-plaintext-secret"
	if _, err := env.sec.Set(ctx, "main-key", plaintext, "workeu"); err != nil {
		t.Fatalf("secret Set: %v", err)
	}
	input := validAPIInput()
	input.SecretName = "main-key"
	input.ExtraHeaders = map[string]string{"X-Api": "api"}
	apiRow, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Tokenizer = "rune"
	connInput.ExtraHeaders = map[string]string{"X-Conn": "conn", "X-Api": "override"}
	connInput.Options = json.RawMessage(`{"temperature":0.4,"reasoning_effort":"medium"}`)
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	snap, err := env.m.ResolveConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	if snap.ID != conn.ID || snap.Type != "chat" || snap.Model != "gpt-4o" || snap.Protocol != api.ProtocolOpenAI ||
		snap.APIID != apiRow.ID || snap.SecretAccount != "workeu" || snap.SecretName != "main-key" ||
		snap.ContextSize != 8192 || snap.ProviderIdentityKey == "" {
		t.Fatalf("snapshot = %+v", snap)
	}
	if snap.Endpoint.Mode != "api" || snap.Endpoint.BaseURL != apiRow.BaseURL {
		t.Fatalf("snapshot endpoint = %+v", snap.Endpoint)
	}
	if snap.Counter == nil || snap.Counter.Encoding() != tokenizer.RuneEncoding {
		t.Fatalf("snapshot counter = %v, want encoding %q", snap.Counter, tokenizer.RuneEncoding)
	}
	if snap.ExtraHeaders["X-Api"] != "override" || snap.ExtraHeaders["X-Conn"] != "conn" {
		t.Fatalf("snapshot extra headers = %v", snap.ExtraHeaders)
	}
	if snap.Options["temperature"] != 0.4 || snap.Options["reasoning_effort"] != "medium" {
		t.Fatalf("snapshot options = %v", snap.Options)
	}
	if snap.MaxConcurrency != 1 || snap.APIMaxConcurrency != 2 {
		t.Fatalf("snapshot concurrency = %d, api %d, want 1 and 2", snap.MaxConcurrency, snap.APIMaxConcurrency)
	}
	if blob, _ := json.Marshal(snap); strings.Contains(string(blob), plaintext) {
		t.Fatalf("snapshot leaked secret plaintext: %s", blob)
	}
	if formatted := fmt.Sprintf("%#v", snap); strings.Contains(formatted, plaintext) {
		t.Fatalf("snapshot formatting leaked secret plaintext")
	}

	// Missing secret at resolve time is an explicit configuration error.
	if _, err := env.sec.Set(ctx, "temp-key", "x", ""); err != nil {
		t.Fatal(err)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE api_config SET secret_name = ? WHERE id = ?`, "gone", apiRow.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := env.m.ResolveConnection(ctx, conn.ID); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("missing secret resolve err = %v, want not_configured", err)
	}
}

func TestListAPIModelsEnrichmentWarningsAndErrors(t *testing.T) {
	t.Parallel()
	modelCache := map[string]map[string]any{
		"gpt-4o": {
			"provider":       "openai",
			"model":          "gpt-4o",
			"context_window": 128000,
			"max_output":     16384,
			"capabilities":   []string{"chat", "vision", "reasoning"},
			"raw":            map[string]any{"mode": "chat"},
		},
	}
	env := newTestEnv(t, modelCache)
	ctx := context.Background()
	var seenKey string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenKey = r.Header.Get("X-Api-Key")
		if strings.HasPrefix(r.URL.Path, "/unauthorized/models") {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"message":"bad key"}}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"gpt-4o"},{"id":"unlisted-model"}]}`)
	}))
	t.Cleanup(srv.Close)
	if _, err := env.sec.Set(ctx, "key", "sk-provider", ""); err != nil {
		t.Fatal(err)
	}
	input := validAPIInput()
	input.BaseURL = srv.URL
	input.AuthMode = "x-api-key"
	input.SecretName = "key"
	apiRow, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	result, err := env.m.ListAPIModels(ctx, apiRow.ID, "")
	if err != nil {
		t.Fatalf("ListAPIModels: %v", err)
	}
	if seenKey != "sk-provider" {
		t.Fatalf("provider auth header = %q", seenKey)
	}
	if len(result.Models) != 2 {
		t.Fatalf("models = %+v", result.Models)
	}
	var gpt, unlisted provider.ModelInfo
	for _, model := range result.Models {
		if model.ID == "gpt-4o" {
			gpt = model
		}
		if model.ID == "unlisted-model" {
			unlisted = model
		}
	}
	if gpt.ContextWindow != 128000 || gpt.MaxOutputTokens != 16384 || !gpt.SupportsVision || !gpt.SupportsReasoning ||
		gpt.Mode != "chat" || gpt.MetadataSource != "litellm" {
		t.Fatalf("enriched model = %+v", gpt)
	}
	if unlisted.ID != "unlisted-model" || unlisted.ContextWindow != 0 {
		t.Fatalf("unlisted model = %+v", unlisted)
	}
	if unlisted.MetadataSource != modelinfo.SourceDefault {
		t.Fatalf("unlisted model source = %q", unlisted.MetadataSource)
	}
	for _, warning := range result.Warnings {
		if strings.Contains(warning, "unlisted-model") {
			t.Fatalf("warning per unknown model: %v", result.Warnings)
		}
	}

	// Upstream error maps to apperr upstream with status detail.
	badInput := validAPIInput()
	badInput.BaseURL = srv.URL + "/unauthorized"
	badInput.AuthMode = "x-api-key"
	badInput.SecretName = "key"
	badAPI, err := env.m.CreateAPI(ctx, badInput)
	if err != nil {
		t.Fatalf("CreateAPI bad: %v", err)
	}
	_, err = env.m.ListAPIModels(ctx, badAPI.ID, "")
	if !apperr.Is(err, apperr.CodeUpstream) {
		t.Fatalf("upstream list models err = %v, want upstream", err)
	}
	ae, _ := apperr.From(err)
	if ae.Details["upstream_status"] != http.StatusUnauthorized {
		t.Fatalf("upstream details = %+v", ae.Details)
	}
}

func newOpenChatConnection(t *testing.T, env *testEnv, ctx context.Context, baseURL string, options string, providerConfig string) provider.Connection {
	t.Helper()
	apiInput := validAPIInput()
	apiInput.BaseURL = baseURL
	apiRow, err := env.m.CreateAPI(ctx, apiInput)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	connInput := validConnectionInput(apiRow.ID)
	connInput.Tokenizer = "rune"
	if options != "" {
		connInput.Options = json.RawMessage(options)
	}
	if providerConfig != "" {
		connInput.ProviderConfig = json.RawMessage(providerConfig)
	}
	conn, err := env.m.CreateConnection(ctx, connInput)
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	return conn
}

func TestOpenChatProviderStreamingAndBody(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var requests int32
	var gotPath string
	var gotBody map[string]any
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&requests, 1)
		gotPath = r.URL.Path
		gotAuth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, ": ping\n\n")
		_, _ = io.WriteString(w, "data: {\"id\":\"resp-prov-1\",\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		_, _ = io.WriteString(w, "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":3}}\n\n")
		_, _ = io.WriteString(w, "data: [DONE]\n\n")
	}))
	t.Cleanup(srv.Close)
	conn := newOpenChatConnection(t, env, ctx, srv.URL,
		`{"temperature":0.5,"max_tokens":64,"extra_params":{"max_tokens":99,"top_p":0.8}}`, "")

	stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
		ConnectionID:       conn.ID,
		Messages:           []api.Message{{Role: "user", Content: "hi"}},
		Stream:             true,
		PreviousResponseID: "prev-1",
		PromptCacheKey:     "cache-1",
	})
	if err != nil {
		t.Fatalf("OpenChat: %v", err)
	}
	var text strings.Builder
	var sawDone bool
	for {
		ev, err := stream.Next(ctx)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatalf("Next: %v", err)
		}
		switch ev.Kind {
		case "text":
			text.WriteString(ev.Text)
		case "done":
			sawDone = true
			if ev.ResponseID != "resp-prov-1" {
				t.Fatalf("done response id = %q", ev.ResponseID)
			}
		}
		if ev.Kind == "done" {
			if _, err := stream.Next(ctx); !errors.Is(err, io.EOF) {
				t.Fatalf("Next after done = %v, want io.EOF", err)
			}
			break
		}
	}
	if err := stream.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if text.String() != "Hello" || !sawDone {
		t.Fatalf("text=%q sawDone=%v", text.String(), sawDone)
	}
	if stream.ResponseID != "resp-prov-1" || stream.FinalText != "Hello" {
		t.Fatalf("metadata id=%q final=%q", stream.ResponseID, stream.FinalText)
	}
	if stream.Usage == nil || stream.Usage.PromptTokens != 11 || stream.Usage.CompletionTokens != 3 || stream.Usage.TotalTokens != 14 {
		t.Fatalf("usage = %+v", stream.Usage)
	}
	if gotPath != "/chat/completions" {
		t.Fatalf("path = %q", gotPath)
	}
	if atomic.LoadInt32(&requests) != 1 {
		t.Fatalf("requests = %d, want 1", requests)
	}
	if gotAuth != "" {
		t.Fatalf("auth = %q", gotAuth)
	}
	if gotBody["model"] != "gpt-4o" || gotBody["stream"] != true {
		t.Fatalf("body base = %v", gotBody)
	}
	if gotBody["temperature"] != 0.5 || gotBody["top_p"] != 0.8 || gotBody["max_tokens"] != float64(99) {
		t.Fatalf("body options = %v", gotBody)
	}
	if gotBody["previous_response_id"] != "prev-1" || gotBody["prompt_cache_key"] != "cache-1" {
		t.Fatalf("body hints = %v", gotBody)
	}
	messages, ok := gotBody["messages"].([]any)
	if !ok || len(messages) != 1 {
		t.Fatalf("messages = %v", gotBody["messages"])
	}
	msg, _ := messages[0].(map[string]any)
	if msg["role"] != "user" || msg["content"] != "hi" {
		t.Fatalf("message = %v", msg)
	}
}

func TestOpenChatProviderPreDeltaOpenBeforeDeltaAndNoRetry(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("pre-delta 429 details and no retry", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var requests int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&requests, 1)
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, `{"error":{"message":"rate limited","type":"rate_limit"}}`)
		}))
		t.Cleanup(srv.Close)
		conn := newOpenChatConnection(t, env, ctx, srv.URL, "", "")
		stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
			ConnectionID: conn.ID,
			Messages:     []api.Message{{Role: "user", Content: "hi"}},
			Stream:       true,
		})
		if stream != nil {
			_ = stream.Close()
			t.Fatal("expected nil stream")
		}
		if !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("err = %v, want upstream", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["retryable"] != true || ae.Details["retry_after"] != 3 || ae.Details["upstream_status"] != http.StatusTooManyRequests {
			t.Fatalf("details = %+v", ae.Details)
		}
		retryable, retryAfter := provider.ErrorRetry(err)
		if !retryable || retryAfter != 3*time.Second {
			t.Fatalf("ErrorRetry = %v %v", retryable, retryAfter)
		}
		if atomic.LoadInt32(&requests) != 1 {
			t.Fatalf("provider retried: requests = %d", requests)
		}
	})

	t.Run("non-sse fails pre-delta", func(t *testing.T) {
		env := newTestEnv(t, nil)
		var requests int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&requests, 1)
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, `<html>not a stream</html>`)
		}))
		t.Cleanup(srv.Close)
		conn := newOpenChatConnection(t, env, ctx, srv.URL, "", "")
		stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
			ConnectionID: conn.ID,
			Messages:     []api.Message{{Role: "user", Content: "hi"}},
			Stream:       true,
		})
		if stream != nil {
			_ = stream.Close()
			t.Fatal("expected nil stream")
		}
		if !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("err = %v, want upstream", err)
		}
		ae, _ := apperr.From(err)
		if ae.Details["retryable"] != true || ae.Details["upstream_type"] != "non_sse" {
			t.Fatalf("details = %+v", ae.Details)
		}
		retryable, _ := provider.ErrorRetry(err)
		if !retryable {
			t.Fatal("non_sse not retryable")
		}
		if atomic.LoadInt32(&requests) != 1 {
			t.Fatalf("requests = %d, want 1", requests)
		}
	})

	t.Run("open blocks until delayed first chunk", func(t *testing.T) {
		env := newTestEnv(t, nil)
		headersWritten := make(chan struct{})
		allowFirst := make(chan struct{})
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if flusher, ok := w.(http.Flusher); ok {
				w.WriteHeader(http.StatusOK)
				flusher.Flush()
			}
			close(headersWritten)
			<-allowFirst
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"late\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		}))
		t.Cleanup(srv.Close)
		conn := newOpenChatConnection(t, env, ctx, srv.URL, "", "")
		opened := make(chan struct {
			stream *provider.ChatStream
			err    error
		}, 1)
		go func() {
			stream, err := env.m.OpenChat(ctx, provider.OpenChatRequest{
				ConnectionID: conn.ID,
				Messages:     []api.Message{{Role: "user", Content: "hi"}},
				Stream:       true,
			})
			opened <- struct {
				stream *provider.ChatStream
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
			if out.err == nil {
				t.Fatal("OpenChat returned before first event")
			}
			t.Fatalf("OpenChat errored early: %v", out.err)
		case <-time.After(100 * time.Millisecond):
		}
		close(allowFirst)
		out := <-opened
		if out.err != nil {
			t.Fatalf("OpenChat: %v", out.err)
		}
		ev, err := out.stream.Next(ctx)
		if err != nil || ev.Kind != "text" || ev.Text != "late" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		_ = out.stream.Close()
	})
}

func TestOpenChatProviderCancelAndResolutionErrors(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("cancel maps context canceled", func(t *testing.T) {
		env := newTestEnv(t, nil)
		serverDone := make(chan struct{}, 1)
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			if flusher, ok := w.(http.Flusher); ok {
				_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
				flusher.Flush()
			}
			<-r.Context().Done()
			serverDone <- struct{}{}
		}))
		t.Cleanup(srv.Close)
		conn := newOpenChatConnection(t, env, ctx, srv.URL, "", "")
		runCtx, cancel := context.WithCancel(ctx)
		stream, err := env.m.OpenChat(runCtx, provider.OpenChatRequest{
			ConnectionID: conn.ID,
			Messages:     []api.Message{{Role: "user", Content: "hi"}},
			Stream:       true,
		})
		if err != nil {
			t.Fatalf("OpenChat: %v", err)
		}
		ev, err := stream.Next(ctx)
		if err != nil || ev.Kind != "text" || ev.Text != "hi" {
			t.Fatalf("first Next = %+v err=%v", ev, err)
		}
		cancel()
		_, err = stream.Next(ctx)
		if err == nil || !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled Next err = %v", err)
		}
		if !apperr.Is(err, apperr.CodeUpstream) {
			t.Fatalf("canceled err = %v, want upstream apperr", err)
		}
		select {
		case <-serverDone:
		case <-time.After(3 * time.Second):
			t.Fatal("server request context was not cancelled")
		}
		_ = stream.Close()
	})

	t.Run("resolution errors", func(t *testing.T) {
		env := newTestEnv(t, nil)
		if _, err := env.m.OpenChat(ctx, provider.OpenChatRequest{Messages: []api.Message{{Role: "user", Content: "hi"}}}); !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("empty connection err = %v, want validation", err)
		}
		if _, err := env.m.OpenChat(ctx, provider.OpenChatRequest{ConnectionID: "missing", Messages: []api.Message{{Role: "user", Content: "hi"}}}); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("missing connection err = %v, want not_found", err)
		}
	})
}

func TestContextSizeHeldToKnownModelMaximum(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, map[string]map[string]any{
		"gpt-4o": {"provider": "openai", "model": "gpt-4o", "context_window": 128000},
	})
	ctx := context.Background()
	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	size := func(n int) *int { return &n }
	model := func(s string) *string { return &s }

	in := validConnectionInput(apiRow.ID)
	in.ContextSize = 500000
	conn, err := env.m.CreateConnection(ctx, in)
	if err != nil || conn.ContextSize != 128000 {
		t.Fatalf("create above the maximum = %d err=%v", conn.ContextSize, err)
	}
	// Not known: taken as sent. Changing to a model with a maximum lowers it.
	conn, err = env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Model: model("local"), ContextSize: size(500000)})
	if err != nil || conn.ContextSize != 500000 {
		t.Fatalf("unknown maximum = %d err=%v", conn.ContextSize, err)
	}
	portable, err := env.m.ExportConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ExportConnection: %v", err)
	}
	conn, err = env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Model: model("gpt-4o")})
	if err != nil || conn.ContextSize != 128000 {
		t.Fatalf("model change = %d err=%v", conn.ContextSize, err)
	}
	if _, err := env.m.PrepareImport(ctx, portable); err != nil {
		t.Fatalf("PrepareImport: %v", err)
	}

	// A row saved before the maximum was known is held when it is read.
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE connection SET context_size = 500000 WHERE id = ?`, conn.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	stored, err := env.m.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got := env.m.HeldContextSize(api.ProtocolOpenAI, stored); got != 128000 {
		t.Fatalf("held size = %d", got)
	}
	snap, err := env.m.ResolveConnection(ctx, conn.ID)
	if err != nil || snap.UsableContext() != 128000-4096 {
		t.Fatalf("usable context = %d err=%v", snap.UsableContext(), err)
	}
}

// The provider's own number decides, whether the catalog says less or more.
func TestListedContextGoesBeforeCatalog(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, map[string]map[string]any{
		"gpt-4o":  {"provider": "openai", "model": "gpt-4o", "context_window": 128000},
		"unsized": {"provider": "openai", "model": "unsized", "context_window": 128000},
	})
	ctx := context.Background()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"data":[{"id":"gpt-4o","context_length":400000},{"id":"unsized"}]}`)
	}))
	t.Cleanup(upstream.Close)
	apiIn := validAPIInput()
	apiIn.BaseURL = upstream.URL
	apiRow, err := env.m.CreateAPI(ctx, apiIn)
	if err != nil {
		t.Fatal(err)
	}
	otherAPI, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatal(err)
	}
	list, err := env.m.ListAPIModels(ctx, apiRow.ID, "chat")
	if err != nil || len(list.Models) != 2 {
		t.Fatalf("ListAPIModels = %+v err=%v", list, err)
	}
	if got := list.Models[0]; got.ListedContext != 400000 || got.ContextWindow != 400000 {
		t.Fatalf("listed model = %+v", got)
	}
	if got := list.Models[1]; got.ListedContext != 0 || got.ContextWindow != 128000 {
		t.Fatalf("catalog value passed as listed: %+v", got)
	}

	num := func(n int) *int { return &n }
	str := func(s string) *string { return &s }
	usable := func(id string) int {
		t.Helper()
		snap, err := env.m.ResolveConnection(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return snap.UsableContext()
	}
	create := func(listed, size int) provider.Connection {
		t.Helper()
		in := validConnectionInput(apiRow.ID)
		in.ListedContext, in.ContextSize = listed, size
		conn, err := env.m.CreateConnection(ctx, in)
		if err != nil {
			t.Fatal(err)
		}
		return conn
	}
	update := func(conn provider.Connection, patch provider.ConnectionPatch) provider.Connection {
		t.Helper()
		out, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, patch)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	if small := create(64000, 100000); small.ContextSize != 64000 || usable(small.ID) != 64000-4096 {
		t.Fatalf("smaller listed maximum: size=%d usable=%d", small.ContextSize, usable(small.ID))
	}
	large := create(400000, 300000)
	if large.ContextSize != 300000 || usable(large.ID) != 300000 {
		t.Fatalf("larger listed maximum: size=%d usable=%d", large.ContextSize, usable(large.ID))
	}
	if over := create(400000, 900000); over.ContextSize != 400000 {
		t.Fatalf("above the listed maximum = %d", over.ContextSize)
	}

	// Kept by other edits, copies and bundles.
	large = update(large, provider.ConnectionPatch{Name: str("large")})
	if large.ListedContext != 400000 || large.ContextSize != 300000 {
		t.Fatalf("rename lost the listed maximum: %+v", large)
	}
	dup, err := env.m.DuplicateConnection(ctx, large.ID, "")
	if err != nil || dup.ListedContext != 400000 || dup.ContextSize != 300000 {
		t.Fatalf("duplicate = %+v err=%v", dup, err)
	}
	portable, err := env.m.ExportConnection(ctx, large.ID)
	if err != nil {
		t.Fatal(err)
	}
	prepared, err := env.m.PrepareImport(ctx, portable)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		out, err := env.m.ImportTx(ctx, tx, prepared, library.ModeCopy)
		dup.ID = out.ID
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := env.m.GetConnection(ctx, dup.ID); err != nil || got.ListedContext != 400000 || got.ContextSize != 300000 {
		t.Fatalf("import = %+v err=%v", got, err)
	}

	// Another model, API or address: the old number is gone.
	moved := update(large, provider.ConnectionPatch{Model: str("local"), ContextSize: num(900000)})
	if moved.ListedContext != 0 || moved.ContextSize != 900000 {
		t.Fatalf("model change = %+v", moved)
	}
	if moved = update(create(400000, 300000), provider.ConnectionPatch{APIID: str(otherAPI.ID)}); moved.ListedContext != 0 || moved.ContextSize != 128000 {
		t.Fatalf("api change = %+v", moved)
	}
	if moved = update(moved, provider.ConnectionPatch{ListedContext: num(500000), ContextSize: num(500000)}); moved.ContextSize != 500000 {
		t.Fatalf("listed again = %+v", moved)
	}
	address := "https://elsewhere.example.test/v1"
	if _, err := env.m.UpdateAPI(ctx, otherAPI.ID, otherAPI.Revision, provider.APIPatch{Name: str("Renamed")}); err != nil {
		t.Fatal(err)
	}
	if got, _ := env.m.GetConnection(ctx, moved.ID); got.ListedContext != 500000 {
		t.Fatalf("api rename cleared the listed maximum: %+v", got)
	}
	if _, err := env.m.UpdateAPI(ctx, otherAPI.ID, otherAPI.Revision+1, provider.APIPatch{BaseURL: &address}); err != nil {
		t.Fatal(err)
	}
	if got, _ := env.m.GetConnection(ctx, moved.ID); got.ListedContext != 0 {
		t.Fatalf("api address change kept the listed maximum: %+v", got)
	}
}

func TestConnectionPartySchemaValidation(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	apiRow, err := env.m.CreateAPI(ctx, validAPIInput())
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}

	valid := validConnectionInput(apiRow.ID)
	valid.Party = json.RawMessage(`{"specialize":true,"max_window":4096}`)
	conn, err := env.m.CreateConnection(ctx, valid)
	if err != nil {
		t.Fatalf("CreateConnection valid party: %v", err)
	}
	if conn.Party["specialize"] != true || conn.Party["max_window"] != nil {
		t.Fatalf("stored party = %v", conn.Party)
	}
	got, err := env.m.GetConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("GetConnection: %v", err)
	}
	if got.Party["specialize"] != true || got.Party["max_window"] != nil {
		t.Fatalf("reloaded party = %v", got.Party)
	}
	snap, err := env.m.ResolveConnection(ctx, conn.ID)
	if err != nil {
		t.Fatalf("ResolveConnection: %v", err)
	}
	if snap.Party["specialize"] != true || snap.Party["max_window"] != nil {
		t.Fatalf("snapshot party = %v", snap.Party)
	}

	empty := validConnectionInput(apiRow.ID)
	empty.Party = json.RawMessage(`null`)
	emptyConn, err := env.m.CreateConnection(ctx, empty)
	if err != nil {
		t.Fatalf("CreateConnection null party: %v", err)
	}
	if len(emptyConn.Party) != 0 {
		t.Fatalf("null party = %v, want empty", emptyConn.Party)
	}

	badCases := []struct {
		name string
		raw  string
	}{
		{"unknown key", `{"specialized":{"enabled":true}}`},
		{"wrong bool type", `{"specialize":"yes"}`},
		{"non-object", `"string"`},
	}
	for _, tc := range badCases {
		input := validConnectionInput(apiRow.ID)
		input.Party = json.RawMessage(tc.raw)
		_, err := env.m.CreateConnection(ctx, input)
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("create %s: err = %v, want validation", tc.name, err)
			continue
		}
		if ae, _ := apperr.From(err); ae.Message != "invalid party" {
			t.Errorf("create %s: message = %q, want %q", tc.name, ae.Message, "invalid party")
		}
		_, err = env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{Party: json.RawMessage(tc.raw)})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("update %s: err = %v, want validation", tc.name, err)
		}
	}

	updated, err := env.m.UpdateConnection(ctx, conn.ID, conn.Revision, provider.ConnectionPatch{
		Party: json.RawMessage(`{"max_window":2048}`),
	})
	if err != nil {
		t.Fatalf("UpdateConnection party: %v", err)
	}
	if len(updated.Party) != 0 {
		t.Fatalf("updated party = %v", updated.Party)
	}
	cleared, err := env.m.UpdateConnection(ctx, conn.ID, updated.Revision, provider.ConnectionPatch{
		Party: json.RawMessage(`null`),
	})
	if err != nil {
		t.Fatalf("clear party: %v", err)
	}
	if len(cleared.Party) != 0 {
		t.Fatalf("cleared party = %v, want empty", cleared.Party)
	}
}

func TestTestAPIAndListProviders(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var providerFetches int32
	var failHealth int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/endpoints"):
			atomic.AddInt32(&providerFetches, 1)
			_, _ = io.WriteString(w, `{"data":{"endpoints":[{"tag":"openai","provider_name":"OpenAI"},{"tag":"anthropic","provider_name":"Anthropic"}]}}`)
		case strings.HasSuffix(r.URL.Path, "/models"):
			if atomic.LoadInt32(&failHealth) == 1 {
				w.WriteHeader(http.StatusUnauthorized)
				_, _ = io.WriteString(w, `{"error":"bad key"}`)
				return
			}
			_, _ = io.WriteString(w, `{"data":[{"id":"a"},{"id":"b"}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	input := validAPIInput()
	input.Protocol = api.ProtocolOpenRouter
	input.BaseURL = srv.URL + "/api/v1"
	apiRow, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	health, err := env.m.TestAPI(ctx, apiRow.ID)
	if err != nil {
		t.Fatalf("TestAPI: %v", err)
	}
	if !health.OK || !health.Reachable || health.Models != 2 || health.Error != "" || health.LatencyMS < 0 {
		t.Fatalf("health = %+v", health)
	}
	atomic.StoreInt32(&failHealth, 1)
	badHealth, err := env.m.TestAPI(ctx, apiRow.ID)
	if err != nil {
		t.Fatalf("TestAPI auth fail: %v", err)
	}
	if badHealth.OK || !badHealth.Reachable || !strings.Contains(badHealth.Error, "401") {
		t.Fatalf("bad health = %+v", badHealth)
	}

	providers, err := env.m.ListAPIProviders(ctx, apiRow.ID, "acme/one")
	if err != nil {
		t.Fatalf("ListAPIProviders: %v", err)
	}
	if len(providers) != 2 || providers[0].ID != "openai" || providers[1].ID != "anthropic" {
		// api returns order openai,anthropic; modelinfo sorts anthropic,openai
		if len(providers) != 2 || providers[0].ID != "anthropic" || providers[1].ID != "openai" {
			t.Fatalf("providers = %+v", providers)
		}
	}
	firstFetches := atomic.LoadInt32(&providerFetches)
	if firstFetches != 1 {
		t.Fatalf("provider fetches = %d, want 1", firstFetches)
	}
	if _, err := env.m.ListAPIProviders(ctx, apiRow.ID, "acme/one"); err != nil {
		t.Fatalf("ListAPIProviders cached: %v", err)
	}
	if got := atomic.LoadInt32(&providerFetches); got != 1 {
		t.Fatalf("provider fetches after cached call = %d, want 1", got)
	}
	// Missing API -> not_found.
	if _, err := env.m.ListAPIProviders(ctx, "missing", "acme/one"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing api providers err = %v", err)
	}
}

func TestTestAPIHealthAndConfigErrors(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	var failHealth atomic.Bool
	var calls int32
	var gotAuth string
	var gotTrace string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&calls, 1)
		if !strings.HasSuffix(r.URL.Path, "/models") {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		gotTrace = r.Header.Get("X-Trace")
		if failHealth.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"error":{"message":"bad key"}}`)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[{"id":"a"},{"id":"b"}]}`)
	}))
	t.Cleanup(srv.Close)

	if _, err := env.sec.Set(ctx, "api-key", "sk-api", "work"); err != nil {
		t.Fatalf("secret Set: %v", err)
	}
	input := validAPIInput()
	input.Name = "Direct API"
	input.BaseURL = srv.URL
	input.SecretName = "api-key"
	input.ExtraHeaders = map[string]string{"X-Trace": "trace-1"}
	apiRow, err := env.m.CreateAPI(ctx, input)
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}

	health, err := env.m.TestAPI(ctx, apiRow.ID)
	if err != nil {
		t.Fatalf("TestAPI: %v", err)
	}
	if !health.OK || !health.Reachable || health.Models != 2 || health.Error != "" || health.LatencyMS < 0 {
		t.Fatalf("api health = %+v", health)
	}
	if gotAuth != "Bearer sk-api" {
		t.Fatalf("api test auth header = %q", gotAuth)
	}
	if gotTrace != "trace-1" {
		t.Fatalf("api test extra header = %q", gotTrace)
	}

	failHealth.Store(true)
	badHealth, err := env.m.TestAPI(ctx, apiRow.ID)
	if err != nil {
		t.Fatalf("TestAPI auth fail: %v", err)
	}
	if badHealth.OK || !badHealth.Reachable || !strings.Contains(badHealth.Error, "401") {
		t.Fatalf("bad api health = %+v", badHealth)
	}

	// Missing secret reference is a config error result, not a transport call.
	if err := env.db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE api_config SET secret_name = ? WHERE id = ?`, "missing-secret", apiRow.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	callsBefore := atomic.LoadInt32(&calls)
	missingSecret, err := env.m.TestAPI(ctx, apiRow.ID)
	if err != nil {
		t.Fatalf("TestAPI missing secret: %v", err)
	}
	if missingSecret.OK || missingSecret.Error == "" || !strings.Contains(missingSecret.Error, "not configured") {
		t.Fatalf("missing secret health = %+v", missingSecret)
	}
	if got := atomic.LoadInt32(&calls); got != callsBefore {
		t.Fatalf("health probe ran with missing secret: calls = %d, want %d", got, callsBefore)
	}

	// Unknown API id returns the standard not_found error.
	if _, err := env.m.TestAPI(ctx, "missing-api"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("missing api test err = %v, want not_found", err)
	}
}

// A NanoGPT key with a plan says so with the model list, and only when the
// service recommends the plan; a failed question leaves the list whole.
func TestModelListSaysWhetherAPlanPays(t *testing.T) {
	t.Parallel()
	env := newTestEnv(t, nil)
	ctx := context.Background()
	for name, tc := range map[string]struct {
		included, answer string
		want             bool
		asked            int32
	}{
		"quota left":       {"true", `{"active":true,"routing":{"recommendedMode":"subscription"}}`, true, 1},
		"quota used up":    {"true", `{"active":true,"routing":{"recommendedMode":"paygo"}}`, false, 1},
		"no answer":        {"true", "", false, 1},
		"nothing included": {"false", `{"routing":{"recommendedMode":"subscription"}}`, false, 0},
	} {
		t.Run(name, func(t *testing.T) {
			var asked atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/api/subscription/v1/usage":
					asked.Add(1)
					if tc.answer == "" {
						w.WriteHeader(http.StatusBadGateway)
						return
					}
					_, _ = io.WriteString(w, tc.answer)
				case strings.HasSuffix(r.URL.Path, "/models"):
					_, _ = io.WriteString(w, `{"data":[{"id":"a","subscription":{"included":`+tc.included+`}}]}`)
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			input := validAPIInput()
			input.Name = name
			input.Protocol = api.ProtocolNanoGPT
			input.BaseURL = srv.URL + "/api/v1"
			row, err := env.m.CreateAPI(ctx, input)
			if err != nil {
				t.Fatal(err)
			}
			list, err := env.m.ListAPIModels(ctx, row.ID, "chat")
			if err != nil || len(list.Models) != 1 || list.PlanPays != tc.want || asked.Load() != tc.asked {
				t.Fatalf("list = %+v, asked %d, err %v", list, asked.Load(), err)
			}
		})
	}
}
