package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/guided"
	"chronicles-decree/server/internal/httpapi"
)

func TestGuidedValidationAtAdmissionKeyOrderAndReplay(t *testing.T) {
	up := &guidedMockUpstream{mode: "success"}
	f := newGuidedProviderFixture(t, up.handler())
	ctx := context.Background()

	// Malformed Idempotency-Key wins over card payload validation (no edge
	// preflight before the action queue).
	badKey := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions",
		map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "x", "extra": 1}},
		map[string]string{"Idempotency-Key": "   "})
	badKey.expect(t, http.StatusBadRequest)
	if e := badKey.errorBody(t); e.Code != "validation" {
		t.Fatalf("bad key code = %q", e.Code)
	}
	if !strings.Contains(strings.ToLower(string(badKey.Body)), "idempotency key") {
		t.Fatalf("bad key error = %s, want idempotency key first", string(badKey.Body))
	}

	// Invalid card is rejected 400 before any action row; its key stays unused.
	invalid := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions",
		map[string]any{"type": "card", "payload": map[string]any{"kind": "universe", "brief": "x", "extra": 1}},
		map[string]string{"Idempotency-Key": "guided-admit-1"})
	invalid.expect(t, http.StatusBadRequest)
	if e := invalid.errorBody(t); e.Code != "validation" {
		t.Fatalf("invalid card code = %q", e.Code)
	}
	if up.callCount() != 0 {
		t.Fatalf("invalid card called provider %d times", up.callCount())
	}

	// Reusing the unused key with a valid body succeeds (no leaked action row).
	body := map[string]any{"type": "card", "payload": map[string]any{"kind": "greeting", "brief": "Hi"}}
	accepted := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
		map[string]string{"Idempotency-Key": "guided-admit-1"})
	accepted.expect(t, http.StatusAccepted)
	var first httpapi.ActionResponse
	accepted.decode(t, &first)
	if first.ID == "" || first.JobID == "" || first.Type != "card" {
		t.Fatalf("accepted action = %+v", first)
	}
	e2eWaitFor(t, 5*time.Second, "guided admission card job done", func() bool {
		jr := f.h.jsonReq(t, f.client, http.MethodGet, "/jobs/"+first.JobID, nil)
		if jr.Status != http.StatusOK {
			return false
		}
		var view httpapi.JobResponse
		jr.decode(t, &view)
		return view.State == "done"
	})
	if up.callCount() != 1 {
		t.Fatalf("provider calls after accepted card = %d, want 1", up.callCount())
	}

	// Replaying the accepted card after the profile connection is cleared must
	// succeed: replay resolution happens before admission validation.
	patchGuidedProfile(t, f.sp, nil, []string{"guided.connection_id"})
	replay := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
		map[string]string{"Idempotency-Key": "guided-admit-1"})
	replay.expect(t, http.StatusAccepted)
	var replayed httpapi.ActionResponse
	replay.decode(t, &replayed)
	if replayed.ID != first.ID || replayed.State != "done" || replayed.JobID != first.JobID {
		t.Fatalf("replayed action = %+v, want same %s", replayed, first.ID)
	}
	if up.callCount() != 1 {
		t.Fatalf("replay called provider: calls = %d", up.callCount())
	}

	// A fresh key after clearing the connection fails pre-row validation.
	fresh := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body,
		map[string]string{"Idempotency-Key": "guided-admit-2"})
	fresh.expect(t, http.StatusBadRequest)
	if e := fresh.errorBody(t); e.Code != "not_configured" {
		t.Fatalf("fresh card without connection code = %q", e.Code)
	}
	if active, err := f.sp.Generation.ListActiveActions(ctx, generation.Owner{Kind: generation.OwnerGuided}); err != nil || len(active) != 0 {
		t.Fatalf("active actions after failed fresh submit = %+v err=%v", active, err)
	}
}

func TestGuidedFutureRegisteredKindSubmitValidationExecution(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeArtifactSSE(w, "resp-lore-1", `{"name":"Book"}`, "stop")
	})
	f := newGuidedProviderFixture(t, handler)
	if err := f.sp.Guided.Registry().Register(guided.KindSpec{
		Kind:            "timeline",
		Label:           "Lorebook",
		AllowedInputs:   []string{"TONE"},
		ShippedTemplate: "{{SCHEMA}}\n{{BRIEF}}",
		ShippedSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{"name": map[string]any{"type": "string"}},
			"required":   []any{"name"},
		},
	}); err != nil {
		t.Fatalf("Register future kind: %v", err)
	}
	body := map[string]any{"type": "card", "payload": map[string]any{"kind": "timeline", "brief": "A book"}}
	resp := f.h.jsonReq(t, f.client, http.MethodPost, "/guided/actions", body, map[string]string{
		"Accept":          "text/event-stream",
		"Idempotency-Key": "guided-future-kind-1",
	})
	resp.expect(t, http.StatusOK)
	frames, err := scanActionSSEFrames(bytes.NewReader(resp.Body), nil)
	if err != nil {
		t.Fatalf("scan future kind frames: %v", err)
	}
	if len(frames) != 3 || frames[0].Event != "start" || frames[1].Event != "artifact" || frames[2].Event != "job_done" {
		t.Fatalf("future kind frames = %+v, want start/artifact/job_done", frames)
	}
	var artifact struct {
		Kind string         `json:"kind"`
		Row  map[string]any `json:"row"`
	}
	if err := json.Unmarshal([]byte(frames[1].Data), &artifact); err != nil {
		t.Fatalf("decode artifact: %v", err)
	}
	if artifact.Kind != "guided" || artifact.Row["kind"] != "timeline" {
		t.Fatalf("artifact payload = %+v", artifact)
	}
	row, _ := artifact.Row["artifact"].(map[string]any)
	if row["name"] != "Book" {
		t.Fatalf("artifact row = %+v", artifact.Row)
	}
}
