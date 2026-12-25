package httpapi_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/universe"
)

func TestArchiveImportRawBodyRoutes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "Archive World"})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	archive, _, err := sp.Catalog.ExportArchive(ctx, "universe", card.ID, "test-build")
	if err != nil {
		t.Fatalf("ExportArchive: %v", err)
	}
	if err := sp.Universes.Delete(ctx, card.ID, card.Revision); err != nil {
		t.Fatalf("Universes.Delete: %v", err)
	}
	path := "/bundles/import-archive?mode=copy"

	// Archive upload with application/zstd succeeds.
	resp := h.request(t, client, http.MethodPost, path, archive, "application/zstd", nil)
	resp.expect(t, http.StatusOK)
	var imported httpapi.BundleImportResponse
	resp.decode(t, &imported)
	if imported.Tally.Imported() < 1 {
		t.Fatalf("import tally = %+v, want imported item", imported.Tally)
	}

	// Accepted octet-stream and absent Content-Type parse the same body.
	resp = h.request(t, client, http.MethodPost, path, archive, "application/octet-stream", nil)
	resp.expect(t, http.StatusOK)
	resp = h.request(t, client, http.MethodPost, path, archive, "", nil)
	resp.expect(t, http.StatusOK)

	// Unsupported and malformed content types are 415 validation.
	resp = h.request(t, client, http.MethodPost, path, archive, "text/plain", nil)
	resp.expect(t, http.StatusUnsupportedMediaType)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unsupported content type code = %q", e.Code)
	}
	resp = h.request(t, client, http.MethodPost, path, archive, "application/zstd; charset", nil)
	resp.expect(t, http.StatusUnsupportedMediaType)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("malformed content type code = %q", e.Code)
	}

	// Empty and corrupt archive bodies are 400 validation.
	for _, body := range [][]byte{{}, []byte("not a zstd archive")} {
		resp = h.request(t, client, http.MethodPost, path, body, "application/zstd", nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("invalid archive body code = %q", e.Code)
		}
	}

	// Oversize archive upload hits the http.max_body_bytes cap with exact limit.
	small := newHarness(t, harnessOptions{overrides: map[string]any{"http.max_body_bytes": 512}})
	smallClient := newJarClient(t)
	smallSess := small.setupAdmin(t, smallClient)
	_ = chatTestSpace(t, small, smallSess.Account.ID)
	big := make([]byte, 600)
	resp = small.request(t, smallClient, http.MethodPost, path, big, "application/zstd", nil)
	resp.expect(t, http.StatusRequestEntityTooLarge)
	e := resp.errorBody(t)
	if e.Code != "validation" {
		t.Fatalf("oversize archive code = %q", e.Code)
	}
	if got := strings.TrimSpace(string(e.Limit)); got != "512" {
		t.Fatalf("oversize archive limit = %q, want 512", got)
	}
}
