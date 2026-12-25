package httpapi_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"chronicles-decree/server/internal/provider"
)

// Deleting a chat ends the picture still being made for it at the provider.
func TestDeletingAChatStopsItsImageCall(t *testing.T) {
	started, ended := make(chan struct{}, 1), make(chan struct{}, 1)
	release := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body) // the server notices a gone client only then
		started <- struct{}{}
		select {
		case <-r.Context().Done():
			ended <- struct{}{}
		case <-release:
		}
	}))
	defer upstream.Close()
	defer close(release)

	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name: "Pictures", Protocol: "openai", BaseURL: upstream.URL, EndpointMode: "api", AuthMode: "bearer",
	})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name: "pictures", Type: "image", APIID: apiRow.ID, Model: "img", ContextSize: 4096,
	})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{"image.connection_id": conn.ID}, nil); err != nil {
		t.Fatal(err)
	}
	created := createChatForTest(t, h, client, "Gone")
	h.jsonReq(t, client, http.MethodPost, "/chats/"+created.ID+"/actions",
		map[string]any{"type": "image", "payload": map[string]any{"mode": "raw", "prompt": "a gate"}},
		map[string]string{"Idempotency-Key": "img"}).expect(t, http.StatusAccepted)
	wait := func(what string, ch <-chan struct{}) {
		t.Helper()
		select {
		case <-ch:
		case <-time.After(10 * time.Second):
			t.Fatal(what)
		}
	}
	wait("the image call never started", started)
	current, err := sp.Chat.Get(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	h.jsonReq(t, client, http.MethodDelete, "/chats/"+created.ID,
		map[string]any{"expected_revision": current.Revision}).expect(t, http.StatusOK)
	wait("the image call went on after its chat was deleted", ended)
}
