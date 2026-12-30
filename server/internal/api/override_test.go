package api_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"testing"

	"chronicles-decree/server/internal/api"
)

// TestPerCallOverrideWinsOverTypedParamsAndRaw proves the per-call override is
// the last word for its field: it beats typed options, extra params, and the
// raw body fragment.
func TestPerCallOverrideWinsOverTypedParamsAndRaw(t *testing.T) {
	t.Parallel()
	var got map[string]any
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		got = nil
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	client := api.NewClient(api.Options{})
	req := &api.Request{
		Model:    "base-model",
		Messages: []api.Message{{Role: "user", Content: "hi"}},
		Typed: map[string]any{
			"max_tokens": 50,
		},
		Params: map[string]any{
			"max_tokens": 99,
		},
		RawRequest: json.RawMessage(`{"max_tokens":128}`),
		Overrides: map[string]any{
			"max_tokens": 1,
		},
	}
	if _, err := client.Chat(context.Background(), protocolByName(t, api.ProtocolOpenRouter),
		apiEndpoint(srv.URL+"/api/v1"), api.Auth{Mode: "bearer", Value: "sk"}, nil, req, nil); err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if got["max_tokens"] != float64(1) {
		t.Fatalf("per-call override lost: %v", got["max_tokens"])
	}
}

// TestPerCallOverrideIsProtocolTranslated proves the override travels through
// the protocol's typed-key mapping (kobold renames repetition_penalty to rep_pen),
// so a per-call value is never dropped by a wire alias.
func TestPerCallOverrideIsProtocolTranslated(t *testing.T) {
	t.Parallel()
	var got map[string]any
	srv := newProvider(t, func(w http.ResponseWriter, r *http.Request) {
		got = nil
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"choices":[{"message":{"content":"ok"}}]}`)
	})
	client := api.NewClient(api.Options{})
	req := &api.Request{
		Model:     "base-model",
		Messages:  []api.Message{{Role: "user", Content: "hi"}},
		Typed:     map[string]any{"repetition_penalty": 1.5},
		Overrides: map[string]any{"repetition_penalty": 1.2},
	}
	if _, err := client.Chat(context.Background(), protocolByName(t, api.ProtocolKoboldCpp),
		apiEndpoint(srv.URL+"/api/v1"), api.Auth{Mode: "bearer", Value: "sk"}, nil, req, nil); err != nil {
		t.Fatalf("Chat: %v", err)
	}
	if got["rep_pen"] != 1.2 {
		t.Fatalf("translated override lost: %v", got["rep_pen"])
	}
	if _, ok := got["repetition_penalty"]; ok {
		t.Fatalf("override leaked an untranslated wire key: %v", got)
	}
}
