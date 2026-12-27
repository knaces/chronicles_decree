package httpapi_test

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
)

// A profile saved by a newer build is named as such on the wire; the space is
// not reported as merely unavailable.
func TestNewerProfileHTTPHasAPlainMessage(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	ctx := context.Background()
	admin := newJarClient(t)
	sess := h.setupAdmin(t, admin)
	path := space.ProfileDBPath(h.dataDir, sess.Account.ID)
	_, release, err := h.spaces.BeginUse(ctx, sess.Account.ID)
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	release()
	if err := h.spaces.Close(ctx); err != nil {
		t.Fatalf("close spaces: %v", err)
	}
	db, err := storage.Open(ctx, path, storage.Profile)
	if err != nil {
		t.Fatalf("open %s: %v", filepath.Base(path), err)
	}
	if err := db.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO schema_migration (version, applied_at) VALUES (999, 1)`)
		return err
	}); err != nil {
		t.Fatalf("raise version: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close profile: %v", err)
	}

	resp := h.jsonReq(t, admin, http.MethodGet, "/profile/config", nil)
	resp.expect(t, http.StatusServiceUnavailable)
	if e := resp.errorBody(t); e.Code != "not_configured" || !strings.Contains(e.Error, "newer version") {
		t.Fatalf("error = %+v", e)
	}
}
