package space

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
)

func TestGuidedProfileOverrideValidation(t *testing.T) {
	sp, _, _, _ := newInternalSpace(t)
	ctx := context.Background()
	if sp.Guided == nil {
		t.Fatal("space.Guided is nil")
	}
	patch := func(p map[string]any, clear []string) error {
		snap, err := sp.Profile.Get(ctx)
		if err != nil {
			t.Fatalf("Profile.Get: %v", err)
		}
		_, err = sp.Profile.Patch(ctx, snap.Revision, p, clear)
		return err
	}
	validTemplate := "PROFILE {{SCHEMA}} {{IF CONTEXT}}CTX={{CONTEXT}}{{END}} {{BRIEF}}"
	validSchema := `{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}`
	if err := patch(map[string]any{
		"guided.universe.template": validTemplate,
		"guided.universe.schema":   validSchema,
	}, nil); err != nil {
		t.Fatalf("valid guided overrides rejected: %v", err)
	}
	if err := patch(map[string]any{"guided.universe.template": "{{NOPE}} {{BRIEF}}"}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("unresolved template err = %v", err)
	}
	if err := patch(map[string]any{"guided.universe.template": "no split marker"}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("missing brief split err = %v", err)
	}
	if err := patch(map[string]any{"guided.universe.schema": `{"type":"object","bad":1}`}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("invalid schema err = %v", err)
	}
	if err := patch(map[string]any{"guided.scenario.schema": `not json`}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("non-JSON schema err = %v", err)
	}
	// Clearing returns to shipped defaults.
	if err := patch(nil, []string{"guided.universe.template", "guided.universe.schema"}); err != nil {
		t.Fatalf("clear guided overrides: %v", err)
	}
	cat, err := sp.Guided.Catalog(ctx)
	if err != nil {
		t.Fatalf("Catalog: %v", err)
	}
	if cat.Scopes[0].TemplateSource != "shipped" || cat.Scopes[0].ProfileTemplate {
		t.Fatalf("universe scope after clear = %+v", cat.Scopes[0])
	}
}
