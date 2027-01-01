package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/space"
)

// configureTestImageConnection creates an image-type provider connection and
// selects it as the profile image.connection_id default so production image
// action admission passes for tests that replace the image executor with a
// fake.
func configureTestImageConnection(t *testing.T, sp *space.Space) provider.Connection {
	t.Helper()
	ctx := context.Background()
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Image API",
		Protocol:       "openai",
		BaseURL:        "http://127.0.0.1:1/v1",
		EndpointMode:   "api",
		AuthMode:       "bearer",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI image test: %v", err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "image-test-conn",
		Type:           "image",
		APIID:          apiRow.ID,
		Model:          "img-test-model",
		ContextSize:    4096,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection image test: %v", err)
	}
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get image test: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{
		"image.connection_id": conn.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch image connection test: %v", err)
	}
	return conn
}

func TestImageRouteRegistrationMetadata(t *testing.T) {
	noReq := reflect.TypeOf(httpapi.NoRequest{})
	empty := reflect.TypeOf(httpapi.Empty{})
	updateReq := reflect.TypeOf(httpapi.ChatImageUpdateRequest{})
	anchorReq := reflect.TypeOf(httpapi.ChatImageAnchorRequest{})
	moveReq := reflect.TypeOf(httpapi.ChatImageMoveRequest{})
	deleteReq := reflect.TypeOf(httpapi.LibraryDeleteRequest{})
	imageRes := reflect.TypeOf(httpapi.ChatImageResponse{})
	groupRes := reflect.TypeOf(httpapi.ChatImageGroupDeleteResponse{})
	listRes := reflect.TypeOf(httpapi.ChatImagesResponse{})
	bytesRes := reflect.TypeOf([]byte(nil))

	foundModule := false
	wantModule := reflect.ValueOf(httpapi.RegisterImageRoutes).Pointer()
	for _, mod := range httpapi.DefaultRouteModules() {
		if reflect.ValueOf(mod).Pointer() == wantModule {
			foundModule = true
			break
		}
	}
	if !foundModule {
		t.Fatal("DefaultRouteModules missing RegisterImageRoutes")
	}

	type wantRoute struct {
		method, path string
		req, res     reflect.Type
		stream       bool
	}
	wants := []wantRoute{
		{http.MethodGet, "/chats/{id}/images", noReq, listRes, false},
		{http.MethodPut, "/chats/{id}/images/{imageID}", updateReq, imageRes, false},
		{http.MethodDelete, "/chats/{id}/images/{imageID}", deleteReq, empty, false},
		{http.MethodPost, "/chats/{id}/images/{imageID}/move", moveReq, imageRes, false},
		{http.MethodPut, "/chats/{id}/images/{imageID}/anchor", anchorReq, imageRes, false},
		{http.MethodPost, "/chats/{id}/images/{imageID}/group-delete", deleteReq, groupRes, false},
		{http.MethodPost, "/chats/{id}/images/{imageID}/gallery", reflect.TypeOf(httpapi.ChatImageGalleryRequest{}), reflect.TypeOf(httpapi.EntityMediaAssetResponse{}), false},
		{http.MethodGet, "/chats/{id}/images/{imageID}/bytes", noReq, bytesRes, true},
	}
	expected := make(map[string]wantRoute, len(wants))
	for _, w := range wants {
		expected[w.method+" "+w.path] = w
	}

	base := httpapi.NewRegistry()
	httpapi.RegisterRoutes(base, httpapi.Deps{Modules: []httpapi.RouteModule{}})
	before := len(base.Routes())
	httpapi.RegisterImageRoutes(base, httpapi.Deps{})
	added := base.Routes()[before:]
	if len(added) != len(wants) {
		t.Fatalf("image routes = %d, want %d", len(added), len(wants))
	}
	standalone := map[string]httpapi.Route{}
	for _, rt := range added {
		key := rt.Method + " " + rt.Path
		if _, dup := standalone[key]; dup {
			t.Fatalf("duplicate standalone image route %s", key)
		}
		standalone[key] = rt
	}
	for key, w := range expected {
		rt, ok := standalone[key]
		if !ok {
			t.Fatalf("standalone missing image route %s", key)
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
			t.Fatalf("default route set missing image route %s", key)
		}
		if rt.Access != httpapi.AccessSession || rt.Summary == "" ||
			rt.Request != w.req || rt.Response != w.res || rt.Stream != w.stream {
			t.Fatalf("default image route %s metadata = %+v", key, rt)
		}
	}
}

type imageUpstreamCall struct {
	Path string
	Body map[string]any
}

func newImageFakeUpstream(t *testing.T, png []byte) (*httptest.Server, func() []imageUpstreamCall) {
	t.Helper()
	pngB64 := base64.StdEncoding.EncodeToString(png)
	var mu sync.Mutex
	var calls []imageUpstreamCall
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		mu.Lock()
		calls = append(calls, imageUpstreamCall{Path: r.URL.Path, Body: body})
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"created": 1700000000,
			"data":    []any{map[string]any{"b64_json": pngB64}},
		})
	}))
	t.Cleanup(srv.Close)
	return srv, func() []imageUpstreamCall {
		mu.Lock()
		defer mu.Unlock()
		out := make([]imageUpstreamCall, len(calls))
		copy(out, calls)
		return out
	}
}

func imageTestPatchChatSettings(t *testing.T, h *testHarness, client *http.Client, chatID string, patch map[string]any) httpapi.ChatSettingsResponse {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodGet, "/chats/"+chatID+"/settings", nil)
	resp.expect(t, http.StatusOK)
	var got httpapi.ChatSettingsResponse
	resp.decode(t, &got)
	resp = h.jsonReq(t, client, http.MethodPatch, "/chats/"+chatID+"/settings", map[string]any{
		"expected_revision": got.Settings.Revision,
		"patch":             patch,
	})
	resp.expect(t, http.StatusOK)
	var patched httpapi.ChatSettingsResponse
	resp.decode(t, &patched)
	return patched
}

func imageTestSubmitAndWait(t *testing.T, h *testHarness, client *http.Client, chatID, key, prompt string) httpapi.JobResponse {
	t.Helper()
	resp := h.jsonReq(t, client, http.MethodPost, "/chats/"+chatID+"/actions",
		map[string]any{"type": "image", "payload": map[string]any{"mode": "raw", "prompt": prompt}},
		map[string]string{"Idempotency-Key": key})
	resp.expect(t, http.StatusAccepted)
	var submitted httpapi.ActionResponse
	resp.decode(t, &submitted)
	if submitted.ID == "" || submitted.JobID == "" || submitted.Type != "image" {
		t.Fatalf("submitted image action = %+v", submitted)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		respJob := h.jsonReq(t, client, http.MethodGet, "/jobs/"+submitted.JobID, nil)
		respJob.expect(t, http.StatusOK)
		var job httpapi.JobResponse
		respJob.decode(t, &job)
		if job.State == "done" || job.State == "error" || job.State == "cancelled" {
			if job.State != "done" {
				t.Fatalf("image job state=%q code=%q error=%q attempts=%+v", job.State, job.Code, job.Error, job.AttemptErrors)
			}
			return job
		}
		if time.Now().After(deadline) {
			t.Fatalf("image job %s did not finish: %+v", submitted.JobID, job)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestChatImageRoutesProductionIntegration(t *testing.T) {
	h := newHarness(t, harnessOptions{})
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()

	png := entityMediaTestPNG(t)
	upstream, calls := newImageFakeUpstream(t, png)

	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Image API",
		Protocol:       "openai",
		BaseURL:        upstream.URL,
		EndpointMode:   "api",
		AuthMode:       "bearer",
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := sp.Providers.CreateConnection(ctx, provider.ConnectionInput{
		Name:           "image-conn",
		Type:           "image",
		APIID:          apiRow.ID,
		Model:          "img-model",
		ContextSize:    8192,
		MaxConcurrency: 1,
	})
	if err != nil {
		t.Fatalf("CreateConnection image: %v", err)
	}
	snap, err := sp.Profile.Get(ctx)
	if err != nil {
		t.Fatalf("Profile.Get: %v", err)
	}
	if _, err := sp.Profile.Patch(ctx, snap.Revision, map[string]any{
		"image.connection_id": conn.ID,
	}, nil); err != nil {
		t.Fatalf("Profile.Patch image connection: %v", err)
	}

	created := createChatForTest(t, h, client, "Image Chat")
	imagesPath := "/chats/" + created.ID + "/images"

	// Empty list and state images are explicit non-null arrays.
	resp := h.jsonReq(t, client, http.MethodGet, imagesPath, nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"images":[]`) {
		t.Fatalf("empty images list body = %s", string(resp.Body))
	}
	var emptyList httpapi.ChatImagesResponse
	resp.decode(t, &emptyList)
	if emptyList.Images == nil || len(emptyList.Images) != 0 || emptyList.HasMore {
		t.Fatalf("empty images list = %+v", emptyList)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/state", nil)
	resp.expect(t, http.StatusOK)
	if !strings.Contains(string(resp.Body), `"images":[]`) {
		t.Fatalf("empty state body missing images array: %s", string(resp.Body))
	}

	// First production image action: fake upstream returns a 1x1 PNG.
	firstJob := imageTestSubmitAndWait(t, h, client, created.ID, "img-prod-1", "cat")
	if firstJob.ImageID == "" || firstJob.Kind != "image" || firstJob.ChatID != created.ID {
		t.Fatalf("first image job = %+v", firstJob)
	}
	upstreamCalls := calls()
	if len(upstreamCalls) != 1 || upstreamCalls[0].Path != "/images/generations" {
		t.Fatalf("upstream calls = %+v", upstreamCalls)
	}
	if got := upstreamCalls[0].Body["prompt"]; got != "cat" {
		t.Fatalf("upstream prompt = %v", got)
	}
	if got := upstreamCalls[0].Body["response_format"]; got != "b64_json" {
		t.Fatalf("upstream response_format = %v", got)
	}
	if got := upstreamCalls[0].Body["size"]; got != "1024x1024" {
		t.Fatalf("upstream size = %v", got)
	}

	// List returns the ready row with all fields and no storage path.
	resp = h.jsonReq(t, client, http.MethodGet, imagesPath, nil)
	resp.expect(t, http.StatusOK)
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("images list leaked storage path: %s", string(resp.Body))
	}
	var list httpapi.ChatImagesResponse
	resp.decode(t, &list)
	if len(list.Images) != 1 || list.HasMore {
		t.Fatalf("images list = %+v", list)
	}
	first := list.Images[0]
	if first.ID != firstJob.ImageID || first.Status != "ready" || first.Origin != "raw" ||
		first.Prompt != "cat" || first.Width != 1024 || first.Height != 1024 ||
		first.Steps != 0 || first.Cfg != 0 || first.Provider != "openai" ||
		first.Model != "img-model" || first.Mime != "image/png" ||
		first.Error != "" || first.AnchorTurnID != nil ||
		first.VariantOf != "" || first.Revision < 1 || first.CreatedAt <= 0 {
		t.Fatalf("first image row = %+v", first)
	}

	// State includes the newest image page.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/state", nil)
	resp.expect(t, http.StatusOK)
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("state leaked storage path: %s", string(resp.Body))
	}
	var state httpapi.ChatStateResponse
	resp.decode(t, &state)
	if len(state.Images) != 1 || state.Images[0].ID != first.ID {
		t.Fatalf("state images = %+v", state.Images)
	}

	// Bytes stream with private cache headers and exact PNG bytes.
	resp = h.request(t, client, http.MethodGet, imagesPath+"/"+first.ID+"/bytes", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if got := resp.Header.Get("Content-Type"); got != "image/png" {
		t.Fatalf("bytes Content-Type = %q", got)
	}
	if got := resp.Header.Get("Cache-Control"); got != "private, no-cache" {
		t.Fatalf("bytes Cache-Control = %q", got)
	}
	etag := resp.Header.Get("ETag")
	if etag == "" {
		t.Fatal("bytes have no ETag")
	}
	if got := resp.Header.Get("Content-Length"); got != strconv.Itoa(len(png)) {
		t.Fatalf("bytes Content-Length = %q", got)
	}
	if !bytes.Equal(resp.Body, png) {
		t.Fatalf("bytes mismatch: got %d want %d", len(resp.Body), len(png))
	}
	resp = h.request(t, client, http.MethodGet, imagesPath+"/"+first.ID+"/bytes", nil, "", map[string]string{"If-None-Match": etag})
	resp.expect(t, http.StatusNotModified)

	// Second image plus history limits drive the default older page and state
	// newest page.
	secondJob := imageTestSubmitAndWait(t, h, client, created.ID, "img-prod-2", "dog")
	imageTestPatchChatSettings(t, h, client, created.ID, map[string]any{
		"history.main_images":  1,
		"history.older_images": 1,
	})
	resp = h.jsonReq(t, client, http.MethodGet, imagesPath, nil)
	resp.expect(t, http.StatusOK)
	var page httpapi.ChatImagesResponse
	resp.decode(t, &page)
	if len(page.Images) != 1 || page.Images[0].ID != secondJob.ImageID ||
		!page.HasMore || page.NextBeforePosition != page.Images[0].Position {
		t.Fatalf("older_images page = %+v", page)
	}
	resp = h.jsonReq(t, client, http.MethodGet,
		imagesPath+"?before_position="+strconv.FormatInt(page.NextBeforePosition, 10), nil)
	resp.expect(t, http.StatusOK)
	var older httpapi.ChatImagesResponse
	resp.decode(t, &older)
	if len(older.Images) != 1 || older.Images[0].ID != first.ID || older.HasMore {
		t.Fatalf("before_position page = %+v", older)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/state", nil)
	resp.expect(t, http.StatusOK)
	var limitedState httpapi.ChatStateResponse
	resp.decode(t, &limitedState)
	if len(limitedState.Images) != 1 || limitedState.Images[0].ID != secondJob.ImageID || !limitedState.HasMoreImages {
		t.Fatalf("history-limited state images = %+v", limitedState.Images)
	}

	// Invalid image payload rejects with validation before any action/image row
	// is created.
	for i, payload := range []map[string]any{
		{"mode": "raw"},
		{"mode": "raw", "prompt": "   "},
		{"mode": "zoom", "prompt": "x"},
	} {
		resp = h.jsonReq(t, client, http.MethodPost, "/chats/"+created.ID+"/actions",
			map[string]any{"type": "image", "payload": payload},
			map[string]string{"Idempotency-Key": "img-bad-" + strconv.Itoa(i)})
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("invalid image payload %d code = %q", i, e.Code)
		}
	}
	resp = h.jsonReq(t, client, http.MethodGet, imagesPath, nil)
	resp.expect(t, http.StatusOK)
	var afterInvalid httpapi.ChatImagesResponse
	resp.decode(t, &afterInvalid)
	if len(afterInvalid.Images) != 1 {
		t.Fatalf("invalid actions changed images: %+v", afterInvalid.Images)
	}
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/"+created.ID+"/state", nil)
	resp.expect(t, http.StatusOK)
	var stateAfterInvalid httpapi.ChatStateResponse
	resp.decode(t, &stateAfterInvalid)
	if len(stateAfterInvalid.Actions) != 0 || len(stateAfterInvalid.Jobs) != 0 {
		t.Fatalf("invalid actions left live state: actions=%+v jobs=%+v", stateAfterInvalid.Actions, stateAfterInvalid.Jobs)
	}

	// Strict query validation.
	for _, path := range []string{
		imagesPath + "?limit=-1",
		imagesPath + "?limit=abc",
		imagesPath + "?before_position=nope",
		imagesPath + "?before_position=-2",
	} {
		resp = h.jsonReq(t, client, http.MethodGet, path, nil)
		resp.expect(t, http.StatusBadRequest)
		if e := resp.errorBody(t); e.Code != "validation" {
			t.Fatalf("%s code = %q, want validation", path, e.Code)
		}
	}

	// Missing chat/row errors map to 404; bytes errors set no-store.
	resp = h.jsonReq(t, client, http.MethodGet, "/chats/missing/images", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("missing chat images code = %q", e.Code)
	}
	for _, path := range []string{
		imagesPath + "/missing/bytes",
		"/chats/missing/images/" + first.ID + "/bytes",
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
}
