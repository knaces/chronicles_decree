package httpapi_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/storage"
)

// TestBodyLimit pins 413 on oversized JSON bodies.
func TestBodyLimit(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	huge := strings.Repeat("a", 65<<20)
	res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"type":"chat","connection":"http://127.0.0.1:9","api":"`+huge+`"}`)
	defer res.Body.Close()
	if res.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want 413", res.StatusCode)
	}
}

// TestImageAssetContainmentRoute pins that a corrupted asset path is not
// served even if a row exists.
func TestImageAssetContainmentRoute(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)
	ctx := context.Background()

	info, err := deps.Chats.CreateSession(ctx, chat.CreateSessionOpts{UniverseName: "CYOA"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	escape, err := deps.Store.CreateImage(ctx, info.ID, storage.ImageRecord{
		Position: 1000, Status: "ready", Path: "../escape.png", MIME: "image/png",
	})
	if err != nil {
		t.Fatalf("CreateImage: %v", err)
	}
	res := doJSON(t, http.MethodGet,
		ts.URL+"/chats/"+itoa(info.ID)+"/images/"+itoa(escape), "")
	defer res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("escape asset status = %d, want 404", res.StatusCode)
	}
}
