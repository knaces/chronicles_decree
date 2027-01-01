package guided_test

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/modelinfo"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/secrets"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/tokenizer"
)

type guidedFixture struct {
	t         *testing.T
	defs      *defaults.Manager
	db        *storage.DB
	profile   *config.ProfileConfig
	providers *provider.Manager
	mgr       *guided.Manager
	apiID     string
	conn      provider.Connection
}

func newGuidedFixture(t *testing.T) *guidedFixture {
	t.Helper()
	dir := t.TempDir()
	defs, err := defaults.Load(filepath.Join("..", "..", "defaults"))
	if err != nil {
		t.Fatalf("defaults.Load: %v", err)
	}
	db, err := storage.Open(context.Background(), filepath.Join(dir, "profile.db"), storage.Profile)
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() {
		if cerr := db.Close(); cerr != nil {
			t.Errorf("db.Close: %v", cerr)
		}
	})
	clock := func() time.Time { return time.Unix(1700000000, 0).UTC() }
	profile := config.NewProfileConfig(db, clock, defs.ProfileSchema())
	sec, err := secrets.New(db, filepath.Join(dir, "secret.key"), clock)
	if err != nil {
		t.Fatalf("secrets.New: %v", err)
	}
	models := modelinfo.New(dir, http.DefaultClient, clock)
	prov := provider.New(db, sec, api.DefaultRegistry(), models, tokenizer.NewFactory(), clock)
	f := &guidedFixture{t: t, defs: defs, db: db, profile: profile, providers: prov}
	ctx := context.Background()
	if _, err := sec.Set(ctx, "guided-secret", "sk-test", ""); err != nil {
		t.Fatalf("Secrets.Set: %v", err)
	}
	apiRow, err := prov.CreateAPI(ctx, provider.APIInput{
		Name:           "Guided API",
		Protocol:       api.ProtocolOpenAI,
		BaseURL:        "http://127.0.0.1:9/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		SecretName:     "guided-secret",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	f.apiID = apiRow.ID
	f.conn = f.createConnection("chat-main", "chat", 16384, "")
	mgr, err := guided.New(guided.Options{Defines: defs, Profile: profile, Providers: prov})
	if err != nil {
		t.Fatalf("guided.New: %v", err)
	}
	f.mgr = mgr
	return f
}

func (f *guidedFixture) createConnection(name, connType string, contextSize int, options string) provider.Connection {
	f.t.Helper()
	var raw json.RawMessage
	if options != "" {
		raw = json.RawMessage(options)
	}
	model := "gpt-test"
	if connType == "image" {
		model = "img-model"
	}
	conn, err := f.providers.CreateConnection(context.Background(), provider.ConnectionInput{
		Name:           name,
		Type:           connType,
		APIID:          f.apiID,
		Model:          model,
		Tokenizer:      "rune",
		ContextSize:    contextSize,
		MaxConcurrency: 1,
		Options:        raw,
	})
	if err != nil {
		f.t.Fatalf("CreateConnection(%s): %v", name, err)
	}
	return conn
}

func (f *guidedFixture) patch(patch map[string]any, clear []string) {
	f.t.Helper()
	ctx := context.Background()
	snap, err := f.profile.Get(ctx)
	if err != nil {
		f.t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := f.profile.Patch(ctx, snap.Revision, patch, clear); err != nil {
		f.t.Fatalf("Profile.Patch: %v", err)
	}
}

func TestShippedCatalogAndPreview(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()
	f.patch(map[string]any{"guided.connection_id": f.conn.ID}, nil)

	cat, err := f.mgr.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog: %v", err)
	}
	if len(cat.Scopes) != 8 {
		t.Fatalf("catalog scopes = %+v", cat.Scopes)
	}
	order := []string{"universe", "scenario", "greeting", "character", "lorebook", "lore_entry", "document", "music"}
	wantNext := map[string][]string{
		"universe":   {"scenario", "lorebook", "character"},
		"scenario":   {"greeting"},
		"greeting":   nil,
		"character":  nil,
		"lorebook":   nil,
		"lore_entry": nil,
	}
	for i, want := range order {
		scope := cat.Scopes[i]
		if scope.Kind != want || scope.TemplateSource != "shipped" || scope.SchemaSource != "shipped" {
			t.Fatalf("scope[%d] = %+v", i, scope)
		}
		if !scope.RequestOverrides || scope.ConnectionNeeded {
			t.Fatalf("scope flags[%d] = %+v", i, scope)
		}
		if len(scope.NextKinds) != len(wantNext[want]) {
			t.Fatalf("scope[%d] next_kinds = %v, want %v", i, scope.NextKinds, wantNext[want])
		}
		for j, next := range wantNext[want] {
			if scope.NextKinds[j] != next {
				t.Fatalf("scope[%d] next_kinds = %v, want %v", i, scope.NextKinds, wantNext[want])
			}
		}
		if _, ok := cat.Templates[want]; !ok || len(cat.Schemas[want]) == 0 {
			t.Fatalf("catalog missing effective template/schema for %s", want)
		}
	}
	if cat.ConnectionID != f.conn.ID || cat.CatalogVersion != "1" {
		t.Fatalf("catalog connection/version = %q/%q", cat.ConnectionID, cat.CatalogVersion)
	}

	preview, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "A rain-soaked harbor heist"})
	if err != nil {
		t.Fatalf("Preview: %v", err)
	}
	if preview.Kind != "universe" || !preview.Fits || preview.TemplateSource != "shipped" || preview.SchemaSource != "shipped" {
		t.Fatalf("preview = %+v", preview)
	}
	if !strings.Contains(preview.Prompt, "A rain-soaked harbor heist") || !strings.Contains(preview.Prompt, `"post_instructions"`) {
		t.Fatalf("preview prompt missing brief or schema: %s", preview.Prompt)
	}
	if !strings.Contains(preview.Prompt, "{{user}}") {
		t.Fatalf("runtime macro not preserved in prompt")
	}
	if preview.PromptTokens <= 0 || preview.ContextSize != 16384 || preview.ConnectionID != f.conn.ID {
		t.Fatalf("preview tokens/context/conn = %+v", preview)
	}
	if len(preview.Blocks) != 2 || preview.Blocks[0].Role != "system" || preview.Blocks[1].Role != "user" {
		t.Fatalf("preview blocks = %+v", preview.Blocks)
	}
}

func TestPreviewValidationAndConnectionResolution(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()

	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "nope", Brief: "x"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown kind err = %v", err)
	}
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "   "}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("empty brief err = %v", err)
	}
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x"}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("missing connection err = %v", err)
	}

	// Profile connection id is used when the request carries none.
	f.patch(map[string]any{"guided.connection_id": f.conn.ID}, nil)
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x"}); err != nil {
		t.Fatalf("profile connection preview: %v", err)
	}
	// Request connection override wins; unknown request id is validation.
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x", ConnectionID: "missing"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unknown connection err = %v", err)
	}

	// Non-chat connection is validation.
	imgConn := f.createConnection("image-conn", "image", 4096, "")
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x", ConnectionID: imgConn.ID}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("image connection err = %v", err)
	}

	// Fit failure names prompt tokens and context size.
	tiny := f.createConnection("tiny-chat", "chat", 50, "")
	_, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x", ConnectionID: tiny.ID})
	if !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("fit failure err = %v", err)
	}
	ae, _ := apperr.From(err)
	if !strings.Contains(ae.Message, "prompt tokens") || !strings.Contains(ae.Message, "context size") {
		t.Fatalf("fit message = %q", ae.Message)
	}
	if ae.Details["context_size"] != 50 {
		t.Fatalf("fit details = %+v", ae.Details)
	}

	// The response size has no part in fit: only the prompt is measured.
	capped := f.createConnection("capped-chat", "chat", 32768, `{"max_tokens": 100000}`)
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x", ConnectionID: capped.ID}); err != nil {
		t.Fatalf("capped fit err = %v", err)
	}

	// Profile connection cleared -> not_configured again.
	f.patch(nil, []string{"guided.connection_id"})
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x"}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("cleared connection err = %v", err)
	}
}

func TestTemplateSchemaOverridePrecedence(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()
	f.patch(map[string]any{"guided.connection_id": f.conn.ID}, nil)

	profileTemplate := "PROFILE {{SCHEMA}} {{IF CONTEXT}}CTX={{CONTEXT}}{{END}} BRIEF={{BRIEF}}"
	profileSchema := `{"type":"object","additionalProperties":false,"properties":{"x":{"type":"string"}},"required":["x"]}`
	f.patch(map[string]any{
		"guided.universe.template": profileTemplate,
		"guided.universe.schema":   profileSchema,
	}, nil)

	preview, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "hello"})
	if err != nil {
		t.Fatalf("profile override preview: %v", err)
	}
	if preview.TemplateSource != "profile" || preview.SchemaSource != "profile" {
		t.Fatalf("sources = %s/%s", preview.TemplateSource, preview.SchemaSource)
	}
	if !strings.Contains(preview.Prompt, "PROFILE ") || !strings.Contains(preview.Prompt, "BRIEF=hello") {
		t.Fatalf("profile template not applied: %q", preview.Prompt)
	}
	if strings.Contains(preview.Prompt, "CTX=") {
		t.Fatalf("empty context conditional rendered: %q", preview.Prompt)
	}

	cat, err := f.mgr.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog: %v", err)
	}
	if !cat.ProfileOverrides["universe"].Template || !cat.ProfileOverrides["universe"].Schema {
		t.Fatalf("catalog overrides = %+v", cat.ProfileOverrides)
	}
	if cat.Scopes[0].TemplateSource != "profile" || cat.Scopes[0].ProfileTemplate != true {
		t.Fatalf("catalog universe scope = %+v", cat.Scopes[0])
	}
	// The original stays readable beside its override.
	if shipped := cat.Shipped["universe"]; shipped.Template == "" || shipped.Template == cat.Templates["universe"] || len(shipped.Schema) == 0 {
		t.Fatalf("shipped universe = %+v", shipped)
	}

	// Request override wins over profile.
	preview, err = f.mgr.Preview(ctx, guided.Request{
		Kind:     "universe",
		Brief:    "hello",
		Template: "REQ {{SCHEMA}} {{BRIEF}}",
		Schema:   `{"type":"object","properties":{"y":{"type":"string"}}}`,
		Context:  "world facts",
	})
	if err != nil {
		t.Fatalf("request override preview: %v", err)
	}
	if preview.TemplateSource != "request" || preview.SchemaSource != "request" {
		t.Fatalf("sources = %s/%s", preview.TemplateSource, preview.SchemaSource)
	}
	if !strings.Contains(preview.Prompt, "REQ ") || strings.Contains(preview.Prompt, `"x"`) {
		t.Fatalf("request override not applied: %q", preview.Prompt)
	}

	// A template without the tag still sends the fields, once and in the system part.
	preview, err = f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "hello", Template: "MINE {{BRIEF}}"})
	if err != nil {
		t.Fatalf("preview without the tag: %v", err)
	}
	first := preview.Blocks[0]
	if first.Role != "system" || !strings.HasPrefix(first.Text, "MINE") || strings.Count(preview.Prompt, `"properties"`) != 1 {
		t.Fatalf("schema of a template without the tag = %q", preview.Prompt)
	}

	// Invalid request overrides fail validation.
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x", Template: "{{NOPE}} {{BRIEF}}"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unresolved template err = %v", err)
	}
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "x", Schema: `{"type":"object","bad":1}`}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid schema err = %v", err)
	}
	// Context conditional renders when CONTEXT is supplied.
	preview, err = f.mgr.Preview(ctx, guided.Request{Kind: "universe", Brief: "hello", Context: "world facts"})
	if err != nil {
		t.Fatalf("context preview: %v", err)
	}
	if !strings.Contains(preview.Prompt, "CTX=world facts") {
		t.Fatalf("context conditional not rendered: %q", preview.Prompt)
	}
}

func TestRegistryRegisterNewKind(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()
	f.patch(map[string]any{"guided.connection_id": f.conn.ID}, nil)

	bad := guided.KindSpec{Kind: "Lorebook", ShippedTemplate: "{{BRIEF}}", ShippedSchema: map[string]any{"type": "object"}}
	if err := f.mgr.Registry().Register(bad); err == nil {
		t.Fatal("uppercase kind accepted")
	}
	badTemplate := guided.KindSpec{Kind: "timeline", ShippedTemplate: "no brief", ShippedSchema: map[string]any{"type": "object"}}
	if err := f.mgr.Registry().Register(badTemplate); err == nil {
		t.Fatal("template without brief accepted")
	}
	badSchema := guided.KindSpec{Kind: "timeline", ShippedTemplate: "{{BRIEF}}", ShippedSchema: map[string]any{}}
	if err := f.mgr.Registry().Register(badSchema); err == nil {
		t.Fatal("empty schema accepted")
	}
	good := guided.KindSpec{
		Kind:            "timeline",
		Label:           "Lorebook",
		ShippedTemplate: "{{SCHEMA}}\n{{BRIEF}}",
		ShippedSchema:   map[string]any{"type": "object", "properties": map[string]any{"name": map[string]any{"type": "string"}}, "required": []any{"name"}},
	}
	if err := f.mgr.Registry().Register(good); err != nil {
		t.Fatalf("Register new kind: %v", err)
	}
	if err := f.mgr.Registry().Register(good); err == nil {
		t.Fatal("duplicate kind accepted")
	}
	cat, err := f.mgr.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog: %v", err)
	}
	if len(cat.Scopes) != 9 || cat.Scopes[8].Kind != "timeline" {
		t.Fatalf("catalog after register = %+v", cat.Scopes)
	}
	if _, err := f.mgr.Preview(ctx, guided.Request{Kind: "timeline", Brief: "a book"}); err != nil {
		t.Fatalf("preview new kind: %v", err)
	}
}

func TestPreflightCard(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()
	f.patch(map[string]any{"guided.connection_id": f.conn.ID}, nil)
	preflight := func(raw json.RawMessage) error {
		var payload map[string]any
		if err := json.Unmarshal(raw, &payload); err != nil {
			t.Fatal(err)
		}
		return f.mgr.ValidateAction(ctx, generation.OwnerGuided, "card", payload)
	}
	valid := json.RawMessage(`{"kind":"universe","brief":"A heist","context":"host draft facts"}`)
	if err := preflight(valid); err != nil {
		t.Fatalf("valid preflight: %v", err)
	}
	// Context flows through preview and card payload validation identically.
	previewWithContext, err := f.mgr.Preview(ctx, guided.Request{
		Kind: "universe", Brief: "A heist", Context: "host draft facts",
	})
	if err != nil {
		t.Fatalf("preview with context: %v", err)
	}
	if !strings.Contains(previewWithContext.Prompt, "A heist") {
		t.Fatalf("context preview prompt = %q", previewWithContext.Prompt)
	}
	cases := []struct {
		name string
		raw  string
		code apperr.Code
	}{
		{"unknown field", `{"kind":"universe","brief":"x","extra":1}`, apperr.CodeValidation},
		{"bad kind", `{"kind":"nope","brief":"x"}`, apperr.CodeValidation},
		{"empty brief", `{"kind":"universe","brief":"  "}`, apperr.CodeValidation},
		{"invalid template", `{"kind":"universe","brief":"x","template":"{{NOPE}} {{BRIEF}}"}`, apperr.CodeValidation},
		{"invalid schema", `{"kind":"universe","brief":"x","schema":"{\"type\":\"object\",\"bad\":1}"}`, apperr.CodeValidation},
		{"unknown connection", `{"kind":"universe","brief":"x","connection_id":"missing"}`, apperr.CodeValidation},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := preflight(json.RawMessage(tc.raw))
			if !apperr.Is(err, tc.code) {
				t.Fatalf("preflight err = %v, want code %s", err, tc.code)
			}
		})
	}
	// Missing profile connection -> not_configured.
	f.patch(nil, []string{"guided.connection_id"})
	if err := preflight(valid); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("missing connection err = %v", err)
	}
}
