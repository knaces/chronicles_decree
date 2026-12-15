package httpapi_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/storage"
)

// TestF14GuidedNoChat pins the guided pre-execution invariant (M-1, F14): a
// guided draft runs the provider and returns a validated artifact, but it never
// creates a chat, a chatlog row, or any chat sync state. The draft is client
// state until the client POSTs /chats, which is the only chat creator.
func TestF14GuidedNoChat(t *testing.T) {
	t.Parallel()

	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{
				"message": map[string]any{"role": "assistant", "content": guidedUniverseJSON},
			}},
		})
	}))
	t.Cleanup(provider.Close)

	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)
	ctx := context.Background()

	// No chat means no chat file, which means no chatlog table and no rows.
	assertNoChat := func(stage string) {
		t.Helper()
		sessions, err := deps.Chats.ListSessions(ctx)
		if err != nil {
			t.Fatalf("%s: ListSessions: %v", stage, err)
		}
		if len(sessions) != 0 {
			t.Fatalf("%s: chats = %d, want 0", stage, len(sessions))
		}
		res := doJSON(t, http.MethodGet, ts.URL+"/chats", "")
		body := decodeBody(t, res)
		res.Body.Close()
		if chats, _ := body["chats"].([]any); len(chats) != 0 {
			t.Fatalf("%s: GET /chats = %v, want empty", stage, body["chats"])
		}
		if _, err := deps.Store.Chat(ctx, 1); !errors.Is(err, storage.ErrChatNotFound) {
			t.Fatalf("%s: chat 1 handle = %v, want ErrChatNotFound (no chatlog rows)", stage, err)
		}
	}

	assertNoChat("before guided draft")
	if res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", ""); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("sync before create = %d, want 404", res.StatusCode)
	} else {
		res.Body.Close()
	}

	if r := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"connection":"`+provider.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create api = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}
	if r := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"guided","api_id":1,"config":{"model":"mock","params":{"chat":{"stream":false}}}}`); r.StatusCode != http.StatusCreated {
		r.Body.Close()
		t.Fatalf("create connection = %d", r.StatusCode)
	} else {
		r.Body.Close()
	}

	res := doJSON(t, http.MethodPost, ts.URL+"/guided/card",
		`{"kind":"universe","input":"a fog-bound glass harbor","connection_id":1}`)
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("guided draft = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	if body["kind"] != "universe" || body["universe"] == nil {
		t.Fatalf("guided draft result = %v", body)
	}

	assertNoChat("after guided draft")
	// The draft leaves no chat scope for sync to describe.
	if res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/sync", ""); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("sync after draft = %d, want 404", res.StatusCode)
	} else {
		res.Body.Close()
	}
}
