package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/images"
	"chronicles-decree/server/internal/media"
	"chronicles-decree/server/internal/universe"
)

func entityMediaTestPNG(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatalf("decode png fixture: %v", err)
	}
	if got := http.DetectContentType(data); got != "image/png" {
		t.Fatalf("png fixture content type = %q", got)
	}
	return data
}

// entityMediaMultipartBody builds a multipart upload. fieldName "" omits the
// file part; an empty fieldName with empty data still writes the part.
func entityMediaMultipartBody(t *testing.T, fieldName string, data []byte, tags []string, note string) ([]byte, string) {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if fieldName != "" {
		fw, err := w.CreateFormFile(fieldName, "upload.png")
		if err != nil {
			t.Fatalf("create form file: %v", err)
		}
		if _, err := fw.Write(data); err != nil {
			t.Fatalf("write form file: %v", err)
		}
	}
	for _, tag := range tags {
		if err := w.WriteField("tags", tag); err != nil {
			t.Fatalf("write tags field: %v", err)
		}
	}
	if note != "" {
		if err := w.WriteField("note", note); err != nil {
			t.Fatalf("write note field: %v", err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatalf("close multipart writer: %v", err)
	}
	return buf.Bytes(), w.FormDataContentType()
}

func TestEntityMediaRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	empty := reflect.TypeOf(httpapi.Empty{})
	listRes := reflect.TypeOf(httpapi.EntityMediaListResponse{})
	assetRes := reflect.TypeOf(httpapi.EntityMediaAssetResponse{})
	updateReq := reflect.TypeOf(httpapi.EntityMediaUpdateRequest{})
	deleteReq := reflect.TypeOf(httpapi.LibraryDeleteRequest{})
	bytesRes := reflect.TypeOf([]byte(nil))

	foundModule := false
	wantModule := reflect.ValueOf(httpapi.RegisterEntityMediaRoutes).Pointer()
	for _, mod := range httpapi.DefaultRouteModules() {
		if reflect.ValueOf(mod).Pointer() == wantModule {
			foundModule = true
			break
		}
	}
	if !foundModule {
		t.Fatal("DefaultRouteModules missing RegisterEntityMediaRoutes")
	}

	type wantRoute struct {
		method, path string
		req, res     reflect.Type
		stream       bool
	}
	kindWants := func(prefix string) []wantRoute {
		return []wantRoute{
			{http.MethodGet, prefix + "/{id}/media", noReq, listRes, false},
			{http.MethodPost, prefix + "/{id}/media", noReq, assetRes, false},
			{http.MethodPut, prefix + "/{id}/media/{assetID}", updateReq, assetRes, false},
			{http.MethodDelete, prefix + "/{id}/media/{assetID}", deleteReq, empty, false},
			{http.MethodGet, prefix + "/{id}/media/{assetID}/bytes", noReq, bytesRes, true},
			{http.MethodPost, prefix + "/{id}/media/bulk", noReq, listRes, false},
			{http.MethodPost, prefix + "/{id}/media/tags", reflect.TypeOf(httpapi.EntityMediaTagsRequest{}), listRes, false},
			{http.MethodPost, prefix + "/{id}/media/reorder", reflect.TypeOf(httpapi.EntityMediaReorderRequest{}), listRes, false},
		}
	}
	wants := append(kindWants("/characters"), kindWants("/universes")...)
	wants = append(wants,
		wantRoute{http.MethodGet, "/media/avatars", noReq, reflect.TypeOf(httpapi.EntityAvatarsResponse{}), false},
		wantRoute{http.MethodPost, "/media/picture-prompt", reflect.TypeOf(httpapi.CardPicturePromptRequest{}), reflect.TypeOf(images.CardPrompt{}), false},
		wantRoute{http.MethodPost, "/media/picture-avatars", reflect.TypeOf(images.AvatarQuery{}), reflect.TypeOf(httpapi.PictureAvatarsResponse{}), false})
	expected := make(map[string]wantRoute, len(wants))
	for _, w := range wants {
		expected[w.method+" "+w.path] = w
	}

	base := httpapi.NewRegistry()
	httpapi.RegisterRoutes(base, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	before := len(base.Routes())
	httpapi.RegisterEntityMediaRoutes(base, httpapi.Deps{})
	added := base.Routes()[before:]
	if len(added) != len(wants) {
		t.Fatalf("entity media routes = %d, want %d", len(added), len(wants))
	}
	standalone := map[string]httpapi.Route{}
	for _, rt := range added {
		key := rt.Method + " " + rt.Path
		if _, dup := standalone[key]; dup {
			t.Fatalf("duplicate standalone entity media route %s", key)
		}
		standalone[key] = rt
	}
	for key, w := range expected {
		rt, ok := standalone[key]
		if !ok {
			t.Fatalf("standalone missing entity media route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" ||
			rt.Request != w.req || rt.Response != w.res || rt.Stream != w.stream {
			t.Fatalf("%s metadata = %+v, want req=%v res=%v stream=%v", key, rt, w.req, w.res, w.stream)
		}
	}

	full := httpapi.NewRegistry()
	httpapi.RegisterRoutes(full, httpapi.Deps{})
	fullByKey := map[string]httpapi.Route{}
	counts := map[string]int{}
	for _, rt := range full.Routes() {
		key := rt.Method + " " + rt.Path
		counts[key]++
		if counts[key] == 1 {
			fullByKey[key] = rt
		}
	}
	for key := range counts {
		if counts[key] != 1 {
			t.Fatalf("default route %s registered %d times, want 1", key, counts[key])
		}
	}
	for key, w := range expected {
		rt, ok := fullByKey[key]
		if !ok {
			t.Fatalf("default route set missing entity media route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" ||
			rt.Request != w.req || rt.Response != w.res || rt.Stream != w.stream {
			t.Fatalf("default entity media route %s metadata = %+v", key, rt)
		}
	}
}

func TestEntityMediaLifecycleAndBytes(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	card, err := sp.Universes.Create(ctx, universe.CardInput{Name: "World"})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	charBase := "/characters/" + sheet.ID + "/media"
	uniBase := "/universes/" + card.ID + "/media"

	// Empty lists are explicit non-null arrays.
	for _, path := range []string{charBase, uniBase} {
		resp := h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusOK)
		if !strings.Contains(string(resp.Body), `"assets":[]`) {
			t.Fatalf("%s empty list body = %s", path, string(resp.Body))
		}
	}

	png := entityMediaTestPNG(t)

	// Multipart upload with repeated tags fields and note.
	body, contentType := entityMediaMultipartBody(t, "file", png,
		[]string{"alpha, beta\ngamma", "beta, delta"}, "  hero portrait  ")
	resp := h.request(t, client, http.MethodPost, charBase, body, contentType, nil)
	resp.expect(t, http.StatusOK)
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("upload response leaked storage path: %s", string(resp.Body))
	}
	var first httpapi.EntityMediaAssetResponse
	resp.decode(t, &first)
	if first.ID == "" || first.Mime != "image/png" || first.SizeBytes != int64(len(png)) ||
		first.Note != "hero portrait" || first.Revision != 1 ||
		first.CreatedAt <= 0 || first.UpdatedAt < first.CreatedAt {
		t.Fatalf("first uploaded asset = %+v", first)
	}
	if !reflect.DeepEqual(first.Tags, []string{"alpha", "beta", "gamma", "delta"}) {
		t.Fatalf("first uploaded tags = %+v", first.Tags)
	}

	// Multipart upload using the image part name and no tags keeps tags as [].
	body, contentType = entityMediaMultipartBody(t, "image", png, nil, "")
	resp = h.request(t, client, http.MethodPost, charBase, body, contentType, nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"tags":[]`) {
		t.Fatalf("upload without tags body = %s", string(resp.Body))
	}
	var second httpapi.EntityMediaAssetResponse
	resp.decode(t, &second)
	if second.ID == "" || second.ID == first.ID || len(second.Tags) != 0 || second.Note != "" {
		t.Fatalf("second uploaded asset = %+v", second)
	}

	// Raw image body upload under a universe with query tags/note.
	resp = h.request(t, client, http.MethodPost, uniBase+"?tags=raw+one,blue%0Atwo&note=from+query",
		png, "image/png", nil)
	resp.expect(t, http.StatusOK)
	var uniAsset httpapi.EntityMediaAssetResponse
	resp.decode(t, &uniAsset)
	if uniAsset.ID == "" || uniAsset.Mime != "image/png" || uniAsset.Note != "from query" ||
		!reflect.DeepEqual(uniAsset.Tags, []string{"raw one", "blue", "two"}) {
		t.Fatalf("universe raw asset = %+v", uniAsset)
	}

	// List matches the media manager's order and exposes no storage paths.
	resp = h.jsonReq(t, client, http.MethodGet, charBase, nil)
	resp.expect(t, http.StatusOK)
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("list response leaked storage path: %s", string(resp.Body))
	}
	var list httpapi.EntityMediaListResponse
	resp.decode(t, &list)
	managed, err := sp.Media.List(ctx, "character", sheet.ID)
	if err != nil {
		t.Fatalf("Media.List: %v", err)
	}
	if len(list.Assets) != 2 || len(managed) != 2 {
		t.Fatalf("list len = %d manager len = %d", len(list.Assets), len(managed))
	}
	for i := range managed {
		if list.Assets[i].ID != managed[i].ID {
			t.Fatalf("list order[%d] = %s, manager = %s", i, list.Assets[i].ID, managed[i].ID)
		}
	}

	// Bytes stream with private cache headers and exact bytes.
	for _, path := range []string{charBase + "/" + first.ID + "/bytes", uniBase + "/" + uniAsset.ID + "/bytes"} {
		resp = h.request(t, client, http.MethodGet, path, nil, "", nil)
		resp.expect(t, http.StatusOK)
		if got := resp.Header.Get("Content-Type"); got != "image/png" {
			t.Fatalf("%s Content-Type = %q", path, got)
		}
		if got := resp.Header.Get("Cache-Control"); got != "private, no-cache" {
			t.Fatalf("%s Cache-Control = %q", path, got)
		}
		h.request(t, client, http.MethodGet, path, nil, "", map[string]string{"If-None-Match": resp.Header.Get("ETag")}).expect(t, http.StatusNotModified)
		if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(png)) {
			t.Fatalf("%s Content-Length = %q", path, got)
		}
		if !bytes.Equal(resp.Body, png) {
			t.Fatalf("%s bytes mismatch", path)
		}
	}

	// A file replaced since its row was read, as a backup can hold it, is still
	// sent whole.
	longer := append(slices.Clone(png), 1, 2, 3)
	file := filepath.Join(h.dataDir, "users", sess.Account.ID, "media", filepath.FromSlash(managed[0].StoragePath))
	if err := os.WriteFile(file, longer, 0o644); err != nil {
		t.Fatal(err)
	}
	resp = h.request(t, client, http.MethodGet, charBase+"/"+managed[0].ID+"/bytes", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if !bytes.Equal(resp.Body, longer) {
		t.Fatalf("replaced picture = %d bytes, want %d", len(resp.Body), len(longer))
	}
	if err := os.WriteFile(file, png, 0o644); err != nil {
		t.Fatal(err)
	}

	// Update tags/note with revision CAS.
	resp = h.jsonReq(t, client, http.MethodPut, charBase+"/"+first.ID, map[string]any{
		"expected_revision": 1,
		"tags":              []string{" updated ", "updated", "x"},
		"note":              "  new note  ",
	})
	resp.expect(t, http.StatusOK)
	var updated httpapi.EntityMediaAssetResponse
	resp.decode(t, &updated)
	if updated.ID != first.ID || updated.Mime != "image/png" || updated.SizeBytes != first.SizeBytes ||
		updated.Revision != 2 || updated.Note != "new note" ||
		!reflect.DeepEqual(updated.Tags, []string{"updated", "x"}) ||
		updated.CreatedAt != first.CreatedAt || updated.UpdatedAt < first.UpdatedAt {
		t.Fatalf("updated asset = %+v", updated)
	}

	// Stale update conflicts with current asset details.
	resp = h.jsonReq(t, client, http.MethodPut, charBase+"/"+first.ID, map[string]any{
		"expected_revision": 1,
		"tags":              []string{"stale"},
		"note":              "stale",
	})
	resp.expect(t, http.StatusConflict)
	if e := resp.errorBody(t); e.Code != "conflict" {
		t.Fatalf("update conflict code = %q", e.Code)
	}
	assertCurrentKeys(t, resp, "id", "mime", "size_bytes", "tags", "note", "created_at", "updated_at", "revision")
	var current struct {
		Revision int64  `json:"revision"`
		Note     string `json:"note"`
	}
	if err := json.Unmarshal(resp.errorBody(t).Current, &current); err != nil {
		t.Fatalf("decode conflict current: %v", err)
	}
	if current.Revision != 2 || current.Note != "new note" {
		t.Fatalf("conflict current = %+v", current)
	}

	// Strict decode rejects unknown update fields.
	resp = h.jsonReq(t, client, http.MethodPut, charBase+"/"+first.ID, map[string]any{
		"expected_revision": 2,
		"tags":              []string{},
		"note":              "",
		"bogus":             true,
	})
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("update unknown field code = %q", e.Code)
	}

	// Universe update path shares the same contract.
	resp = h.jsonReq(t, client, http.MethodPut, uniBase+"/"+uniAsset.ID, map[string]any{
		"expected_revision": 1,
		"tags":              []string{"world"},
		"note":              "world asset",
	})
	resp.expect(t, http.StatusOK)
	var uniUpdated httpapi.EntityMediaAssetResponse
	resp.decode(t, &uniUpdated)
	if uniUpdated.Revision != 2 || uniUpdated.Note != "world asset" ||
		!reflect.DeepEqual(uniUpdated.Tags, []string{"world"}) {
		t.Fatalf("universe updated = %+v", uniUpdated)
	}

	// Delete follows the library revision-body convention.
	resp = h.jsonReq(t, client, http.MethodDelete, charBase+"/"+first.ID, map[string]any{
		"expected_revision": 1,
	})
	resp.expect(t, http.StatusConflict)
	assertCurrentKeys(t, resp, "id", "revision")
	resp = h.jsonReq(t, client, http.MethodDelete, charBase+"/"+first.ID, map[string]any{
		"expected_revision": 2,
	})
	resp.expect(t, http.StatusOK)
	if strings.TrimSpace(string(resp.Body)) != "{}" {
		t.Fatalf("delete response body = %s", string(resp.Body))
	}
	resp = h.jsonReq(t, client, http.MethodDelete, charBase+"/"+first.ID, map[string]any{
		"expected_revision": 2,
	})
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("deleted asset code = %q", e.Code)
	}

	// Bytes errors set no-store.
	resp = h.request(t, client, http.MethodGet, charBase+"/"+first.ID+"/bytes", nil, "", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("deleted bytes code = %q", e.Code)
	}
	if got := resp.Header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("deleted bytes Cache-Control = %q, want no-store", got)
	}

	// Remaining list has only the second asset.
	resp = h.jsonReq(t, client, http.MethodGet, charBase, nil)
	resp.expect(t, http.StatusOK)
	resp.decode(t, &list)
	if len(list.Assets) != 1 || list.Assets[0].ID != second.ID {
		t.Fatalf("list after delete = %+v", list.Assets)
	}

	// Unknown entities and assets map to 404; bytes errors stay no-store.
	resp = h.jsonReq(t, client, http.MethodGet, "/characters/missing/media", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("unknown character list code = %q", e.Code)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/universes/missing/media", nil)
	resp.expect(t, http.StatusNotFound)
	body, contentType = entityMediaMultipartBody(t, "file", png, nil, "")
	resp = h.request(t, client, http.MethodPost, "/characters/missing/media", body, contentType, nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("unknown character upload code = %q", e.Code)
	}
	for _, path := range []string{
		"/characters/missing/media/some-asset/bytes",
		charBase + "/missing/bytes",
	} {
		resp = h.request(t, client, http.MethodGet, path, nil, "", nil)
		resp.expect(t, http.StatusNotFound)
		if e := resp.errorBody(t); e.Code != "not_found" {
			t.Fatalf("%s code = %q", path, e.Code)
		}
		if got := resp.Header.Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s Cache-Control = %q, want no-store", path, got)
		}
	}

	// Unsafe asset ids and traversal segments reject validation with no-store.
	for _, suffix := range []string{"/bad%24id/bytes", "/../bytes"} {
		resp = h.request(t, client, http.MethodGet, charBase+suffix, nil, "", nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s code = %q, want validation", suffix, e.Code)
		}
		if got := resp.Header.Get("Cache-Control"); got != "no-store" {
			t.Fatalf("%s Cache-Control = %q, want no-store", suffix, got)
		}
	}

	// Method mismatch returns JSON 405 with Allow.
	resp = h.request(t, client, http.MethodPatch, charBase, nil, "", nil)
	resp.expect(t, http.StatusMethodNotAllowed)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("method mismatch code = %q", e.Code)
	}
	allow := resp.Header.Get("Allow")
	if !strings.Contains(allow, http.MethodGet) || !strings.Contains(allow, http.MethodPost) {
		t.Fatalf("method mismatch Allow = %q", allow)
	}
}

func TestEntityMediaUploadValidationAndOversize(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	sheet, err := sp.Characters.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil {
		t.Fatalf("Characters.Create: %v", err)
	}
	base := "/characters/" + sheet.ID + "/media"

	// Unsupported file bytes in multipart.
	body, contentType := entityMediaMultipartBody(t, "file", []byte("not an image"), nil, "")
	resp := h.request(t, client, http.MethodPost, base, body, contentType, nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unsupported multipart file code = %q", e.Code)
	}

	// Empty file part and missing file part.
	body, contentType = entityMediaMultipartBody(t, "file", nil, nil, "")
	resp = h.request(t, client, http.MethodPost, base, body, contentType, nil)
	resp.expect(t, http.StatusBadRequest)
	body, contentType = entityMediaMultipartBody(t, "", nil, []string{"orphan"}, "note")
	resp = h.request(t, client, http.MethodPost, base, body, contentType, nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("missing file part code = %q", e.Code)
	}

	// Raw unsupported bytes and empty raw body.
	resp = h.request(t, client, http.MethodPost, base, []byte("not an image"), "image/png", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unsupported raw bytes code = %q", e.Code)
	}
	resp = h.request(t, client, http.MethodPost, base, []byte{}, "image/png", nil)
	resp.expect(t, http.StatusBadRequest)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("empty raw body code = %q", e.Code)
	}

	// Unsupported upload Content-Type and missing multipart boundary.
	resp = h.request(t, client, http.MethodPost, base, []byte("x"), "text/plain", nil)
	resp.expect(t, http.StatusUnsupportedMediaType)
	if e := resp.errorBody(t); e.Code != "validation" {
		t.Fatalf("unsupported content type code = %q", e.Code)
	}
	resp = h.request(t, client, http.MethodPost, base, []byte("x"), "multipart/form-data", nil)
	resp.expect(t, http.StatusUnsupportedMediaType)

	// Raw body past the gallery file cap is 413 with the cap as limit.
	big := make([]byte, media.MaxGalleryFileBytes+1)
	resp = h.request(t, client, http.MethodPost, base, big, "image/png", nil)
	resp.expect(t, http.StatusRequestEntityTooLarge)
	e := resp.errorBody(t)
	if e.Code != "validation" {
		t.Fatalf("oversize raw code = %q", e.Code)
	}
	if got := strings.TrimSpace(string(e.Limit)); got != strconv.Itoa(media.MaxGalleryFileBytes) {
		t.Fatalf("oversize raw limit = %q, want %d", got, media.MaxGalleryFileBytes)
	}

	// Multipart file part past the gallery cap is 413 with the gallery limit.
	body, contentType = entityMediaMultipartBody(t, "file", big, nil, "")
	resp = h.request(t, client, http.MethodPost, base, body, contentType, nil)
	resp.expect(t, http.StatusRequestEntityTooLarge)
	e = resp.errorBody(t)
	if e.Code != "validation" {
		t.Fatalf("oversize multipart part code = %q", e.Code)
	}
	if got := strings.TrimSpace(string(e.Limit)); got != strconv.Itoa(media.MaxGalleryFileBytes) {
		t.Fatalf("oversize multipart part limit = %q, want %d", got, media.MaxGalleryFileBytes)
	}

	// Multipart body over http.max_body_bytes is 413 with the transport limit.
	small := newHarness(t, harnessOptions{overrides: map[string]any{"http.max_body_bytes": 512}})
	smallClient := newJarClient(t)
	smallSess := small.setupAdmin(t, smallClient)
	smallSp := chatTestSpace(t, small, smallSess.Account.ID)
	smallSheet, err := smallSp.Characters.Create(ctx, character.SheetInput{Name: "Mira"})
	if err != nil {
		t.Fatalf("small Characters.Create: %v", err)
	}
	smallBase := "/characters/" + smallSheet.ID + "/media"
	payload := bytes.Repeat([]byte("a"), 600)
	body, contentType = entityMediaMultipartBody(t, "file", payload, nil, "")
	resp = small.request(t, smallClient, http.MethodPost, smallBase, body, contentType, nil)
	resp.expect(t, http.StatusRequestEntityTooLarge)
	e = resp.errorBody(t)
	if e.Code != "validation" {
		t.Fatalf("oversize multipart body code = %q", e.Code)
	}
	if got := strings.TrimSpace(string(e.Limit)); got != "512" {
		t.Fatalf("oversize multipart body limit = %q, want 512", got)
	}

	// Nothing persisted by rejected uploads.
	resp = h.jsonReq(t, client, http.MethodGet, base, nil)
	resp.expect(t, http.StatusOK)
	var list httpapi.EntityMediaListResponse
	resp.decode(t, &list)
	if len(list.Assets) != 0 {
		t.Fatalf("rejected uploads persisted assets: %+v", list.Assets)
	}
}
