package httpapi_test

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/publiclink"
	"chronicles-decree/server/internal/storage"
)

func (r *imageRowHarness) allowLinks(t *testing.T, on bool) {
	t.Helper()
	rev, err := r.h.sysCfg.Revision(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := r.h.sysCfg.Patch(context.Background(), rev, map[string]any{"sharing.public_links": on}, nil); err != nil {
		t.Fatal(err)
	}
}

func (r *imageRowHarness) share(t *testing.T, kind, owner, id string) httpapi.PublicLinkCreatedResponse {
	t.Helper()
	resp := r.h.jsonReq(t, r.client, http.MethodPost, "/public-links",
		map[string]any{"kind": kind, "owner_id": owner, "media_id": id})
	resp.expect(t, http.StatusOK)
	var out httpapi.PublicLinkCreatedResponse
	resp.decode(t, &out)
	return out
}

func (r *imageRowHarness) links(t *testing.T) httpapi.PublicLinksResponse {
	t.Helper()
	resp := r.h.jsonReq(t, r.client, http.MethodGet, "/public-links", nil)
	resp.expect(t, http.StatusOK)
	var out httpapi.PublicLinksResponse
	resp.decode(t, &out)
	return out
}

// open asks for a link the way a stranger's browser does.
func (r *imageRowHarness) open(t *testing.T, path string) *apiResponse {
	t.Helper()
	return r.h.request(t, newRawClient(), http.MethodGet, path, nil, "", map[string]string{"Accept": "text/html,*/*"})
}

func (r *imageRowHarness) mustShow(t *testing.T, path string) {
	t.Helper()
	resp := r.open(t, path)
	resp.expect(t, http.StatusOK)
	if !bytes.Equal(resp.Body, r.png) || resp.Header.Get("Content-Type") != "image/png" {
		t.Fatalf("link answered %q with %d bytes", resp.Header.Get("Content-Type"), len(resp.Body))
	}
	for name, want := range map[string]string{
		"X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex",
		"Referrer-Policy": "no-referrer", "Cache-Control": "public, max-age=60",
	} {
		if got := resp.Header.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

func (r *imageRowHarness) mustMiss(t *testing.T, why, path string) {
	t.Helper()
	resp := r.open(t, path)
	if resp.Status != http.StatusNotFound {
		t.Fatalf("%s: status %d, want 404", why, resp.Status)
	}
	if e := resp.errorBody(t); e.Code != "not_found" || e.Error != "not found" {
		t.Fatalf("%s: error = %+v, must not tell why", why, e)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("%s: Cache-Control = %q", why, got)
	}
}

func TestPublicLinkShowsOnePictureUntilItEnds(t *testing.T) {
	now := time.Now()
	r := newImageRowHarnessWith(t, harnessOptions{clock: func() time.Time { return now }})
	img := r.generateImage(t, "k1", "a gate")

	// Off by default: no link can be made.
	r.h.jsonReq(t, r.client, http.MethodPost, "/public-links",
		map[string]any{"kind": "chat", "owner_id": r.chatID, "media_id": img.ID}).expect(t, http.StatusForbidden)
	if r.links(t).Allowed {
		t.Fatal("links must start switched off")
	}
	r.allowLinks(t, true)

	made := r.share(t, "chat", r.chatID, img.ID)
	r.mustShow(t, made.Path)
	if got := r.links(t); !got.Allowed || len(got.Links) != 1 || got.Links[0] != made.Link {
		t.Fatalf("links = %+v", got)
	}
	r.mustMiss(t, "unknown", "/public/media/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")

	r.allowLinks(t, false)
	r.mustMiss(t, "switched off", made.Path)
	r.allowLinks(t, true)
	r.mustShow(t, made.Path)

	r.h.jsonReq(t, r.client, http.MethodDelete, "/public-links/"+made.Link.ID, nil).expect(t, http.StatusOK)
	r.mustMiss(t, "revoked", made.Path)
	r.h.jsonReq(t, r.client, http.MethodDelete, "/public-links/"+made.Link.ID, nil).expect(t, http.StatusNotFound)

	// The link promised the old picture, not whatever takes its place.
	made = r.share(t, "chat", r.chatID, img.ID)
	r.submitActionAndWait(t, "k2", "image.regenerate", map[string]any{"image_id": img.ID, "in_place": true})
	r.mustMiss(t, "replaced", made.Path)
	if got := r.links(t); len(got.Links) != 0 {
		t.Fatalf("a dead link is still listed: %+v", got)
	}

	made = r.share(t, "chat", r.chatID, img.ID)
	current := r.imageByID(t, img.ID)
	r.h.jsonReq(t, r.client, http.MethodDelete, r.imagePath(img.ID), map[string]any{"expected_revision": current.Revision}).
		expect(t, http.StatusOK)
	r.mustMiss(t, "picture deleted", made.Path)
}

func TestPublicLinkExpiresAndFollowsItsOwner(t *testing.T) {
	now := time.Now()
	r := newImageRowHarnessWith(t, harnessOptions{clock: func() time.Time { return now }})
	r.allowLinks(t, true)
	img := r.generateImage(t, "k1", "a gate")

	body := map[string]any{"kind": "chat", "owner_id": r.chatID, "media_id": img.ID, "expires_at": now.Add(-time.Minute).UnixMilli()}
	r.h.jsonReq(t, r.client, http.MethodPost, "/public-links", body).expect(t, http.StatusBadRequest)
	body["expires_at"] = now.Add(time.Minute).UnixMilli()
	resp := r.h.jsonReq(t, r.client, http.MethodPost, "/public-links", body)
	resp.expect(t, http.StatusOK)
	var timed httpapi.PublicLinkCreatedResponse
	resp.decode(t, &timed)
	r.mustShow(t, timed.Path)
	now = now.Add(2 * time.Minute)
	r.mustMiss(t, "expired", timed.Path)

	// Galleries work the same way; an import under the same id is a new picture.
	ctx := context.Background()
	sheet, err := r.sp.Characters.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil {
		t.Fatal(err)
	}
	asset, err := r.sp.Media.Add(ctx, "character", sheet.ID, r.png, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	gallery := r.share(t, "character", sheet.ID, asset.ID)
	if _, err := r.sp.Media.Update(ctx, "character", sheet.ID, asset.ID, asset.Revision, "", []string{"x"}, ""); err != nil {
		t.Fatal(err)
	}
	r.mustShow(t, gallery.Path)
	r.h.jsonReq(t, r.client, http.MethodPost, "/public-links",
		map[string]any{"kind": "universe", "owner_id": sheet.ID, "media_id": asset.ID}).expect(t, http.StatusNotFound)

	chatLink := r.share(t, "chat", r.chatID, img.ID)
	if err := r.sp.Chats.Delete(ctx, r.chatID); err != nil {
		t.Fatal(err)
	}
	r.mustMiss(t, "chat deleted", chatLink.Path)
	r.mustShow(t, gallery.Path)

	// Another account neither sees nor ends the link.
	store := publiclink.New(r.h.sysDB, nil)
	if others, err := store.List(ctx, "someone-else"); err != nil || len(others) != 0 {
		t.Fatalf("another account sees %+v, %v", others, err)
	}
	if err := store.Revoke(ctx, "someone-else", gallery.Link.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("revoke by another account = %v, want not found", err)
	}
	r.mustShow(t, gallery.Path)

	// A disabled or deleted owner takes it along.
	if err := r.h.sysDB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE account SET active = 0`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	r.mustMiss(t, "owner disabled", gallery.Path)
	if err := r.h.sysDB.Write(ctx, func(tx storage.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE account SET active = 1`); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM account`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := r.h.sysDB.Read(ctx, func(tx storage.Tx) error {
		return tx.QueryRow(ctx, `SELECT COUNT(*) FROM public_link`).Scan(&left)
	}); err != nil || left != 0 {
		t.Fatalf("links left after the account went = %d, %v", left, err)
	}
}

func TestPublicLinkLimitsMissesAndKeepsItsSecretOutOfTheLog(t *testing.T) {
	var log bytes.Buffer
	r := newImageRowHarnessWith(t, harnessOptions{logger: slog.New(slog.NewTextHandler(&log, nil))})
	r.allowLinks(t, true)
	img := r.generateImage(t, "k1", "a gate")
	made := r.share(t, "chat", r.chatID, img.ID)

	throttled := false
	for range 10 {
		resp := r.open(t, "/public/media/wrong")
		throttled = throttled || resp.Status == http.StatusTooManyRequests
	}
	if !throttled {
		t.Fatal("misses from one address are never limited")
	}
	// Working links and signing in are unaffected.
	r.mustShow(t, made.Path)
	r.links(t)

	r.h.ts.Close() // no request is writing to the log any more
	secret := strings.TrimPrefix(made.Path, "/public/media/")
	if strings.Contains(log.String(), secret) || !strings.Contains(log.String(), "/public/media/...") {
		t.Fatal("the log must show the request without the link's secret")
	}
}
