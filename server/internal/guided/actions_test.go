package guided_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
)

func registerLorebookKind(t *testing.T, f *guidedFixture) {
	t.Helper()
	spec := guided.KindSpec{
		Kind:            "timeline",
		Label:           "Lorebook",
		AllowedInputs:   []string{"TONE"},
		ShippedTemplate: "{{SCHEMA}}\n{{BRIEF}}",
		ShippedSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{"name": map[string]any{"type": "string"}},
			"required":   []any{"name"},
		},
	}
	if err := f.mgr.Registry().Register(spec); err != nil {
		t.Fatalf("Register future kind: %v", err)
	}
}

func TestValidateActionRegistryBackedAndStrict(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()
	f.patch(map[string]any{"guided.connection_id": f.conn.ID}, nil)
	registerLorebookKind(t, f)

	if err := f.mgr.ValidateAction(ctx, generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "A heist"}); err != nil {
		t.Fatalf("valid universe card rejected: %v", err)
	}
	// Future registered kind (removed generation allowlist) validates.
	if err := f.mgr.ValidateAction(ctx, generation.OwnerGuided, "card", map[string]any{"kind": "timeline", "brief": "A book"}); err != nil {
		t.Fatalf("registered future kind rejected: %v", err)
	}
	// Non-guided owners and non-card types are not owned here.
	if err := f.mgr.ValidateAction(ctx, generation.OwnerChat, "card", map[string]any{"kind": "nope", "brief": " "}); err != nil {
		t.Fatalf("chat owner card not ignored: %v", err)
	}
	if err := f.mgr.ValidateAction(ctx, generation.OwnerGuided, "cancel", map[string]any{"extra": 1}); err != nil {
		t.Fatalf("cancel not ignored: %v", err)
	}
	cases := []struct {
		name    string
		owner   generation.OwnerKind
		typ     string
		payload map[string]any
		code    apperr.Code
	}{
		{"unknown field", generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x", "extra": 1.0}, apperr.CodeValidation},
		{"unknown kind", generation.OwnerGuided, "card", map[string]any{"kind": "nope", "brief": "x"}, apperr.CodeValidation},
		{"empty brief", generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "  "}, apperr.CodeValidation},
		{"invalid template", generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x", "template": "{{NOPE}} {{BRIEF}}"}, apperr.CodeValidation},
		{"invalid schema", generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x", "schema": `{"type":"object","bad":1}`}, apperr.CodeValidation},
		{"unknown connection", generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x", "connection_id": "missing"}, apperr.CodeValidation},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := f.mgr.ValidateAction(ctx, tc.owner, tc.typ, tc.payload); !apperr.Is(err, tc.code) {
				t.Fatalf("ValidateAction err = %v, want %s", err, tc.code)
			}
		})
	}

	// Connection hint resolves through the same connection precedence.
	hint, err := f.mgr.ConnectionHint(ctx, generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x"})
	if err != nil {
		t.Fatalf("ConnectionHint: %v", err)
	}
	if hint.ConnBucket != f.conn.ID || hint.PoolKey == "" || hint.MaxConcurrency != 1 {
		t.Fatalf("ConnectionHint = %+v, want conn %s non-empty pool", hint, f.conn.ID)
	}
	if _, err := f.mgr.ConnectionHint(ctx, generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x", "connection_id": "missing"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("ConnectionHint unknown connection err = %v, want validation", err)
	}
	// Missing profile connection surfaces not_configured from validation.
	f.patch(nil, []string{"guided.connection_id"})
	if err := f.mgr.ValidateAction(ctx, generation.OwnerGuided, "card", map[string]any{"kind": "universe", "brief": "x"}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("missing connection err = %v, want not_configured", err)
	}
}

func TestValidateProfileOverridesRegistryBacked(t *testing.T) {
	f := newGuidedFixture(t)
	ctx := context.Background()
	registerLorebookKind(t, f)

	values := func(template, schema string) map[string]any {
		return map[string]any{
			"guided": map[string]any{
				"universe": map[string]any{"template": "SHIP {{SCHEMA}} {{BRIEF}}", "schema": `{"type":"object"}`},
				"timeline": map[string]any{"template": template, "schema": schema},
			},
		}
	}
	if err := f.mgr.ValidateProfileOverrides(ctx, values("{{TONE}} {{SCHEMA}} {{IF CONTEXT}}{{CONTEXT}}{{END}} {{BRIEF}}", `{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}`)); err != nil {
		t.Fatalf("valid future-kind overrides rejected: %v", err)
	}
	if err := f.mgr.ValidateProfileOverrides(ctx, values("{{NOPE}} {{SCHEMA}} {{BRIEF}}", "")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unresolved future-kind template err = %v, want validation", err)
	}
	if err := f.mgr.ValidateProfileOverrides(ctx, values("{{TONE}} {{SCHEMA}} {{BRIEF}}", `{"type":"object","bad":1}`)); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid future-kind schema err = %v, want validation", err)
	}
	// Blank overrides are ignored.
	if err := f.mgr.ValidateProfileOverrides(ctx, map[string]any{"guided": map[string]any{"timeline": map[string]any{"template": "  ", "schema": ""}}}); err != nil {
		t.Fatalf("blank overrides rejected: %v", err)
	}
}
