package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/httpapi"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/space"
)

type imageRowHarness struct {
	h      *testHarness
	client *http.Client
	sp     *space.Space
	chatID string
	png    []byte
}

func newImageRowHarness(t *testing.T) *imageRowHarness {
	t.Helper()
	return newImageRowHarnessWith(t, harnessOptions{})
}

func newImageRowHarnessWith(t *testing.T, opts harnessOptions) *imageRowHarness {
	t.Helper()
	png := entityMediaTestPNG(t)
	upstream, _ := newImageFakeUpstream(t, png)
	return newImageRowHarnessOn(t, upstream.URL, png, opts)
}

func newImageRowHarnessForURL(t *testing.T, upstreamURL string, png []byte) *imageRowHarness {
	t.Helper()
	return newImageRowHarnessOn(t, upstreamURL, png, harnessOptions{})
}

func newImageRowHarnessOn(t *testing.T, upstreamURL string, png []byte, opts harnessOptions) *imageRowHarness {
	t.Helper()
	h := newHarness(t, opts)
	client := newJarClient(t)
	sess := h.setupAdmin(t, client)
	sp := chatTestSpace(t, h, sess.Account.ID)
	ctx := context.Background()
	apiRow, err := sp.Providers.CreateAPI(ctx, provider.APIInput{
		Name:           "Image API",
		Protocol:       "openai",
		BaseURL:        upstreamURL,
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
	created := createChatForTest(t, h, client, "Image Row Chat")
	return &imageRowHarness{h: h, client: client, sp: sp, chatID: created.ID, png: png}
}

func (r *imageRowHarness) appendRow(t *testing.T, role, text string, position int64) chat.Row {
	t.Helper()
	row, err := r.sp.Chat.AppendRow(context.Background(), r.chatID, chat.RowInput{
		Role: role, Text: text, Position: &position,
	})
	if err != nil {
		t.Fatalf("AppendRow(%s @%d): %v", role, position, err)
	}
	return row
}

func (r *imageRowHarness) listImages(t *testing.T) []httpapi.ChatImageResponse {
	t.Helper()
	resp := r.h.jsonReq(t, r.client, http.MethodGet, "/chats/"+r.chatID+"/images", nil)
	resp.expect(t, http.StatusOK)
	var page httpapi.ChatImagesResponse
	resp.decode(t, &page)
	return page.Images
}

func (r *imageRowHarness) imageByID(t *testing.T, imageID string) httpapi.ChatImageResponse {
	t.Helper()
	for _, img := range r.listImages(t) {
		if img.ID == imageID {
			return img
		}
	}
	t.Fatalf("image %q not found in chat %q", imageID, r.chatID)
	return httpapi.ChatImageResponse{}
}

func (r *imageRowHarness) submitActionAndWait(t *testing.T, key, typ string, payload map[string]any) httpapi.JobResponse {
	t.Helper()
	resp := r.h.jsonReq(t, r.client, http.MethodPost, "/chats/"+r.chatID+"/actions",
		map[string]any{"type": typ, "payload": payload},
		map[string]string{"Idempotency-Key": key})
	resp.expect(t, http.StatusAccepted)
	var submitted httpapi.ActionResponse
	resp.decode(t, &submitted)
	if submitted.ID == "" || submitted.JobID == "" || submitted.Type != typ {
		t.Fatalf("submitted action = %+v", submitted)
	}
	deadline := time.Now().Add(10 * time.Second)
	for {
		respJob := r.h.jsonReq(t, r.client, http.MethodGet, "/jobs/"+submitted.JobID, nil)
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
		time.Sleep(5 * time.Millisecond)
	}
}

func (r *imageRowHarness) generateImage(t *testing.T, key, prompt string) httpapi.ChatImageResponse {
	t.Helper()
	job := r.submitActionAndWait(t, key, "image", map[string]any{"mode": "raw", "prompt": prompt})
	return r.imageByID(t, job.ImageID)
}

func (r *imageRowHarness) regenerateImage(t *testing.T, key, imageID string) httpapi.ChatImageResponse {
	t.Helper()
	job := r.submitActionAndWait(t, key, "image.regenerate", map[string]any{
		"image_id": imageID, "overrides": map[string]any{},
	})
	return r.imageByID(t, job.ImageID)
}

func (r *imageRowHarness) imagePath(imageID string) string {
	return "/chats/" + r.chatID + "/images/" + imageID
}

func (r *imageRowHarness) requireBytes(t *testing.T, imageID string) {
	t.Helper()
	resp := r.h.request(t, r.client, http.MethodGet, r.imagePath(imageID)+"/bytes", nil, "", nil)
	resp.expect(t, http.StatusOK)
	if got := resp.Header.Get("Content-Type"); got != "image/png" {
		t.Fatalf("bytes Content-Type = %q, want image/png", got)
	}
	if !bytes.Equal(resp.Body, r.png) {
		t.Fatalf("bytes mismatch for %s: got %d bytes, want %d", imageID, len(resp.Body), len(r.png))
	}
}

func (r *imageRowHarness) requireBytesGone(t *testing.T, imageID string) {
	t.Helper()
	resp := r.h.request(t, r.client, http.MethodGet, r.imagePath(imageID)+"/bytes", nil, "", nil)
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("deleted bytes code = %q, want not_found", e.Code)
	}
}

type imageRowConflict struct {
	Code           string          `json:"code"`
	Position       int64           `json:"position"`
	ExistingRow    string          `json:"existing_row"`
	ExistingSource string          `json:"existing_source"`
	Current        json.RawMessage `json:"current"`
}

func decodeImageRowConflict(t *testing.T, resp *apiResponse) (imageRowConflict, httpapi.ChatImageResponse) {
	t.Helper()
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("conflict body leaked storage_path: %s", string(resp.Body))
	}
	var out imageRowConflict
	if err := json.Unmarshal(resp.Body, &out); err != nil {
		t.Fatalf("decode conflict: %v (%s)", err, string(resp.Body))
	}
	if out.Code != "conflict" {
		t.Fatalf("conflict code = %q body=%s", out.Code, string(resp.Body))
	}
	if len(out.Current) == 0 {
		t.Fatalf("conflict missing current: %s", string(resp.Body))
	}
	var img httpapi.ChatImageResponse
	if err := json.Unmarshal(out.Current, &img); err != nil {
		t.Fatalf("decode conflict current: %v (%s)", err, string(out.Current))
	}
	return out, img
}

func decodeImageRowPositionConflict(t *testing.T, resp *apiResponse) imageRowConflict {
	t.Helper()
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("conflict body leaked storage_path: %s", string(resp.Body))
	}
	var out imageRowConflict
	if err := json.Unmarshal(resp.Body, &out); err != nil {
		t.Fatalf("decode position conflict: %v (%s)", err, string(resp.Body))
	}
	if out.Code != "conflict" || out.Position == 0 {
		t.Fatalf("position conflict body = %s", string(resp.Body))
	}
	if len(out.Current) != 0 {
		t.Fatalf("position conflict carries current: %s", string(resp.Body))
	}
	return out
}

func expectImageRowValidation(t *testing.T, resp *apiResponse) testError {
	t.Helper()
	resp.expect(t, http.StatusBadRequest)
	e := resp.errorBody(t)
	if e.Code != "validation" {
		t.Fatalf("code = %q, want validation; body=%s", e.Code, string(resp.Body))
	}
	return e
}

func expectImageRowNotFound(t *testing.T, resp *apiResponse) {
	t.Helper()
	resp.expect(t, http.StatusNotFound)
	if e := resp.errorBody(t); e.Code != "not_found" {
		t.Fatalf("code = %q, want not_found; body=%s", e.Code, string(resp.Body))
	}
}

func expectNoStoragePathLeak(t *testing.T, resp *apiResponse) {
	t.Helper()
	if strings.Contains(string(resp.Body), "storage_path") {
		t.Fatalf("response leaked storage_path: %s", string(resp.Body))
	}
}

func TestChatImageRowUpdateAndAnchorRoutes(t *testing.T) {
	r := newImageRowHarness(t)
	boundary := r.appendRow(t, "user", "boundary", 1000)
	assistant := r.appendRow(t, "assistant", "reply", 2000)
	img := r.generateImage(t, "row-update-gen", "cat")
	if img.AnchorTurnID == nil || *img.AnchorTurnID != boundary.ID {
		t.Fatalf("default anchor = %+v, want %s", img.AnchorTurnID, boundary.ID)
	}
	base := r.imagePath(img.ID)

	// Update replaces editable metadata with revision CAS and returns the bare
	// ChatImageResponse without storage_path.
	resp := r.h.jsonReq(t, r.client, http.MethodPut, base, map[string]any{
		"expected_revision": img.Revision,
		"prompt":            "  new prompt  ",
		"negative":          " new neg ",
		"focus":             " new focus ",
	})
	resp.expect(t, http.StatusOK)
	expectNoStoragePathLeak(t, resp)
	var updated httpapi.ChatImageResponse
	resp.decode(t, &updated)
	if updated.ID != img.ID || updated.Prompt != "new prompt" || updated.Negative != "new neg" ||
		updated.Focus != "new focus" || updated.Revision != img.Revision+1 {
		t.Fatalf("updated image = %+v", updated)
	}
	if updated.Position != img.Position || updated.Width != img.Width || updated.Height != img.Height ||
		updated.Seed != img.Seed || updated.Steps != img.Steps || updated.Cfg != img.Cfg ||
		updated.Provider != img.Provider || updated.Model != img.Model || updated.Mime != img.Mime ||
		updated.Status != img.Status || updated.Origin != img.Origin ||
		updated.VariantOf != img.VariantOf || updated.CreatedAt != img.CreatedAt ||
		updated.AnchorTurnID == nil || *updated.AnchorTurnID != boundary.ID {
		t.Fatalf("update changed immutable fields: %+v", updated)
	}
	if got := r.imageByID(t, img.ID); got.Prompt != "new prompt" || got.Revision != updated.Revision ||
		got.Negative != "new neg" || got.Focus != "new focus" {
		t.Fatalf("persisted updated row = %+v", got)
	}
	r.requireBytes(t, img.ID)

	// Stale revision is a 409 conflict carrying the current row.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, base, map[string]any{
		"expected_revision": img.Revision,
		"prompt":            "stale", "negative": "", "focus": "",
	})
	resp.expect(t, http.StatusConflict)
	_, cur := decodeImageRowConflict(t, resp)
	if cur.ID != img.ID || cur.Revision != updated.Revision || cur.Prompt != "new prompt" {
		t.Fatalf("stale update current = %+v", cur)
	}

	// Strict decode rejects immutable/unknown fields.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, base, map[string]any{
		"expected_revision": updated.Revision,
		"prompt":            "x", "negative": "", "focus": "",
		"width": 1024,
	})
	e := expectImageRowValidation(t, resp)
	if !strings.Contains(e.Detail, "unknown field") {
		t.Fatalf("unknown field detail = %q", e.Detail)
	}

	// Missing image and missing chat map to 404.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, r.imagePath("missing"), map[string]any{
		"expected_revision": 1, "prompt": "x", "negative": "", "focus": "",
	})
	expectImageRowNotFound(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPut, "/chats/missing/images/"+img.ID, map[string]any{
		"expected_revision": 1, "prompt": "x", "negative": "", "focus": "",
	})
	expectImageRowNotFound(t, resp)

	// Anchor validation: non-boundary 400, missing row 404, empty string 400,
	// unknown field 400; none mutate the row.
	anchorPath := base + "/anchor"
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": updated.Revision, "anchor_turn_id": assistant.ID,
	})
	expectImageRowValidation(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": updated.Revision, "anchor_turn_id": "missing-row",
	})
	expectImageRowNotFound(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": updated.Revision, "anchor_turn_id": "",
	})
	expectImageRowValidation(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": updated.Revision, "anchor_turn_id": boundary.ID, "extra": true,
	})
	e = expectImageRowValidation(t, resp)
	if !strings.Contains(e.Detail, "unknown field") {
		t.Fatalf("anchor unknown field detail = %q", e.Detail)
	}
	if got := r.imageByID(t, img.ID); got.Revision != updated.Revision ||
		got.AnchorTurnID == nil || *got.AnchorTurnID != boundary.ID {
		t.Fatalf("invalid anchors mutated row: %+v", got)
	}

	// Omitted anchor_turn_id detaches (SQL NULL; boundary row still exists).
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": updated.Revision,
	})
	resp.expect(t, http.StatusOK)
	expectNoStoragePathLeak(t, resp)
	if !strings.Contains(string(resp.Body), `"anchor_turn_id":null`) {
		t.Fatalf("detach response missing null anchor: %s", string(resp.Body))
	}
	var detached httpapi.ChatImageResponse
	resp.decode(t, &detached)
	if detached.AnchorTurnID != nil || detached.Revision != updated.Revision+1 {
		t.Fatalf("omitted-anchor detach = %+v", detached)
	}
	// Explicit null also detaches.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": detached.Revision, "anchor_turn_id": nil,
	})
	resp.expect(t, http.StatusOK)
	var detachedNull httpapi.ChatImageResponse
	resp.decode(t, &detachedNull)
	if detachedNull.AnchorTurnID != nil || detachedNull.Revision != detached.Revision+1 {
		t.Fatalf("null-anchor detach = %+v", detachedNull)
	}
	if got := r.imageByID(t, img.ID); got.AnchorTurnID != nil {
		t.Fatalf("detached anchor re-resolved: %+v", got.AnchorTurnID)
	}
	r.requireBytes(t, img.ID)

	// Stale anchor revision conflicts with the current detached row.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": detached.Revision, "anchor_turn_id": boundary.ID,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != img.ID || cur.Revision != detachedNull.Revision || cur.AnchorTurnID != nil {
		t.Fatalf("stale anchor current = %+v", cur)
	}

	// Valid boundary anchor sets the row and persists.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, anchorPath, map[string]any{
		"expected_revision": detachedNull.Revision, "anchor_turn_id": boundary.ID,
	})
	resp.expect(t, http.StatusOK)
	var reanchored httpapi.ChatImageResponse
	resp.decode(t, &reanchored)
	if reanchored.AnchorTurnID == nil || *reanchored.AnchorTurnID != boundary.ID ||
		reanchored.Revision != detachedNull.Revision+1 {
		t.Fatalf("re-anchored row = %+v", reanchored)
	}
	if got := r.imageByID(t, img.ID); got.AnchorTurnID == nil || *got.AnchorTurnID != boundary.ID {
		t.Fatalf("persisted re-anchor = %+v", got.AnchorTurnID)
	}
	r.requireBytes(t, img.ID)

	// Anchor missing image/chat.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, r.imagePath("missing")+"/anchor", map[string]any{
		"expected_revision": 1, "anchor_turn_id": boundary.ID,
	})
	expectImageRowNotFound(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPut, "/chats/missing/images/"+img.ID+"/anchor", map[string]any{
		"expected_revision": 1, "anchor_turn_id": boundary.ID,
	})
	expectImageRowNotFound(t, resp)
}

func TestChatImageRowMoveRoutes(t *testing.T) {
	r := newImageRowHarness(t)
	r0 := r.appendRow(t, "user", "r0", 500)
	r1 := r.appendRow(t, "user", "r1", 1500)
	a2 := r.appendRow(t, "assistant", "a2", 2500)
	root := r.generateImage(t, "move-root", "cat")
	other := r.generateImage(t, "move-other", "dog")
	variant := r.regenerateImage(t, "move-variant", root.ID)
	if root.Position != 3500 || other.Position != 4500 || variant.Position != 5500 ||
		variant.VariantOf != root.ID {
		t.Fatalf("move setup positions root=%d other=%d variant=%d", root.Position, other.Position, variant.Position)
	}
	if root.AnchorTurnID == nil || *root.AnchorTurnID != r1.ID {
		t.Fatalf("root default anchor = %+v, want %s", root.AnchorTurnID, r1.ID)
	}
	rTop := r.appendRow(t, "assistant", "rTop", 10000)
	base := r.imagePath(root.ID)
	movePath := base + "/move"
	rev := func() int64 { return r.imageByID(t, root.ID).Revision }
	rowNeighbor := func(id string) map[string]any { return map[string]any{"kind": "row", "id": id} }
	imgNeighbor := func(id string) map[string]any { return map[string]any{"kind": "image", "id": id} }

	// Structural validation and strict decode.
	for _, body := range []map[string]any{
		{"expected_revision": rev()},
		{"expected_revision": rev(), "before": imgNeighbor(root.ID)},
		{"expected_revision": rev(), "after": imgNeighbor(root.ID)},
		{"expected_revision": rev(), "before": rowNeighbor(r0.ID), "after": rowNeighbor(r0.ID)},
		{"expected_revision": rev(), "before": map[string]any{"kind": "bogus", "id": r0.ID}},
		{"expected_revision": rev(), "before": map[string]any{"kind": "row", "id": " "}},
		{"expected_revision": rev(), "before": map[string]any{"kind": "row", "id": r0.ID, "extra": 1}},
	} {
		resp := r.h.jsonReq(t, r.client, http.MethodPost, movePath, body)
		if body["before"] != nil {
			if m, ok := body["before"].(map[string]any); ok && m["extra"] != nil {
				e := expectImageRowValidation(t, resp)
				if !strings.Contains(e.Detail, "unknown field") {
					t.Fatalf("move unknown field detail = %q", e.Detail)
				}
				continue
			}
		}
		expectImageRowValidation(t, resp)
	}
	if got := r.imageByID(t, root.ID); got.Position != root.Position || got.Revision != root.Revision {
		t.Fatalf("invalid moves mutated root: %+v", got)
	}

	// Missing neighbors/image/chat are 404.
	for _, path := range []string{movePath, "/chats/missing/images/" + root.ID + "/move"} {
		resp := r.h.jsonReq(t, r.client, http.MethodPost, path, map[string]any{
			"expected_revision": rev(), "before": rowNeighbor("missing-row"),
		})
		expectImageRowNotFound(t, resp)
	}
	resp := r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": rev(), "before": imgNeighbor("missing-image"),
	})
	expectImageRowNotFound(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, r.imagePath("missing")+"/move", map[string]any{
		"expected_revision": 1, "before": rowNeighbor(r0.ID),
	})
	expectImageRowNotFound(t, resp)

	// Stale revision conflicts carrying the current row.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": root.Revision - 1, "before": rowNeighbor(rTop.ID),
	})
	resp.expect(t, http.StatusConflict)
	_, cur := decodeImageRowConflict(t, resp)
	if cur.ID != root.ID || cur.Revision != root.Revision || cur.Position != root.Position {
		t.Fatalf("stale move current = %+v", cur)
	}

	// Chat-row collision and image-row collision expose shared allocator details.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": rev(), "before": rowNeighbor(r1.ID),
	})
	resp.expect(t, http.StatusConflict)
	pc := decodeImageRowPositionConflict(t, resp)
	if pc.Position != 2500 || pc.ExistingRow != a2.ID || pc.ExistingSource != "" {
		t.Fatalf("chat-row move conflict = %+v", pc)
	}
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": rev(), "after": imgNeighbor(variant.ID),
	})
	resp.expect(t, http.StatusConflict)
	pc = decodeImageRowPositionConflict(t, resp)
	if pc.Position != 4500 || pc.ExistingSource != "chat_image" || pc.ExistingRow != "" {
		t.Fatalf("image-row move conflict = %+v", pc)
	}

	// Computed position equal to current and out-of-bounds validations.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": rev(), "before": rowNeighbor(a2.ID),
	})
	expectImageRowValidation(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": rev(), "after": rowNeighbor(r0.ID),
	})
	expectImageRowValidation(t, resp)

	// Happy path: one before neighbor.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": rev(), "before": rowNeighbor(rTop.ID),
	})
	resp.expect(t, http.StatusOK)
	expectNoStoragePathLeak(t, resp)
	var moved httpapi.ChatImageResponse
	resp.decode(t, &moved)
	if moved.Position != 11000 || moved.Revision != root.Revision+1 ||
		moved.AnchorTurnID == nil || *moved.AnchorTurnID != r1.ID {
		t.Fatalf("moved image = %+v", moved)
	}
	r.requireBytes(t, root.ID)

	// Happy path: one after neighbor.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": moved.Revision, "after": rowNeighbor(rTop.ID),
	})
	resp.expect(t, http.StatusOK)
	var moved2 httpapi.ChatImageResponse
	resp.decode(t, &moved2)
	if moved2.Position != 9000 || moved2.Revision != moved.Revision+1 {
		t.Fatalf("after-neighbor moved image = %+v", moved2)
	}

	// Both ordered neighbors use the integer midpoint (mixed row and image).
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": moved2.Revision,
		"before":            rowNeighbor(a2.ID),
		"after":             imgNeighbor(other.ID),
	})
	resp.expect(t, http.StatusOK)
	var moved3 httpapi.ChatImageResponse
	resp.decode(t, &moved3)
	if moved3.Position != 3500 || moved3.Revision != moved2.Revision+1 {
		t.Fatalf("midpoint moved image = %+v", moved3)
	}

	// Both-neighbor ordering, gap, and overflow validations.
	gapA := r.appendRow(t, "assistant", "gapA", 20000)
	gapB := r.appendRow(t, "assistant", "gapB", 20001)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": moved3.Revision, "before": rowNeighbor(gapA.ID), "after": rowNeighbor(gapB.ID),
	})
	expectImageRowValidation(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": moved3.Revision, "before": imgNeighbor(other.ID), "after": rowNeighbor(a2.ID),
	})
	expectImageRowValidation(t, resp)
	maxRow := r.appendRow(t, "assistant", "maxRow", chat.MaxHistoryPosition)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, movePath, map[string]any{
		"expected_revision": moved3.Revision, "before": rowNeighbor(maxRow.ID),
	})
	expectImageRowValidation(t, resp)

	final := r.imageByID(t, root.ID)
	if final.Position != 3500 || final.Revision != moved3.Revision ||
		final.AnchorTurnID == nil || *final.AnchorTurnID != r1.ID {
		t.Fatalf("final root after moves = %+v", final)
	}
	if got := r.imageByID(t, other.ID); got.Position != other.Position || got.Revision != other.Revision {
		t.Fatalf("neighbor image mutated: %+v", got)
	}
	if got := r.imageByID(t, variant.ID); got.Position != variant.Position || got.Revision != variant.Revision {
		t.Fatalf("variant image mutated: %+v", got)
	}
	r.requireBytes(t, root.ID)
	_ = r0
}

func TestChatImageRowDeleteAndGroupDeleteRoutes(t *testing.T) {
	r := newImageRowHarness(t)
	root := r.generateImage(t, "del-root", "cat")
	v1 := r.regenerateImage(t, "del-v1", root.ID)
	v2 := r.regenerateImage(t, "del-v2", root.ID)
	other := r.generateImage(t, "del-other", "dog")
	if root.Position != 0 || v1.Position != 1000 || v2.Position != 2000 || other.Position != 3000 {
		t.Fatalf("delete setup positions root=%d v1=%d v2=%d other=%d",
			root.Position, v1.Position, v2.Position, other.Position)
	}
	rootPath := r.imagePath(root.ID)
	v1Path := r.imagePath(v1.ID)
	v2Path := r.imagePath(v2.ID)
	otherPath := r.imagePath(other.ID)

	// Root with variants rejects single delete carrying the current root.
	resp := r.h.jsonReq(t, r.client, http.MethodDelete, rootPath, map[string]any{
		"expected_revision": root.Revision,
	})
	resp.expect(t, http.StatusConflict)
	_, cur := decodeImageRowConflict(t, resp)
	if cur.ID != root.ID || cur.Revision != root.Revision || len(cur.VariantOf) != 0 {
		t.Fatalf("root-with-variants current = %+v", cur)
	}
	if len(r.listImages(t)) != 4 {
		t.Fatalf("root-with-variants delete removed rows")
	}
	r.requireBytes(t, root.ID)

	// Stale single delete conflicts; strict decode rejects unknown fields.
	resp = r.h.jsonReq(t, r.client, http.MethodDelete, otherPath, map[string]any{
		"expected_revision": other.Revision - 1,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != other.ID || cur.Revision != other.Revision {
		t.Fatalf("stale delete current = %+v", cur)
	}
	resp = r.h.jsonReq(t, r.client, http.MethodDelete, otherPath, map[string]any{
		"expected_revision": other.Revision, "extra": true,
	})
	expectImageRowValidation(t, resp)
	resp = r.h.request(t, r.client, http.MethodDelete, otherPath, nil, "", nil)
	expectImageRowValidation(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodDelete, r.imagePath("missing"), map[string]any{
		"expected_revision": 1,
	})
	expectImageRowNotFound(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodDelete, "/chats/missing/images/"+other.ID, map[string]any{
		"expected_revision": 1,
	})
	expectImageRowNotFound(t, resp)

	// Single delete of a variant child removes row and bytes only for that row.
	resp = r.h.jsonReq(t, r.client, http.MethodDelete, v1Path, map[string]any{
		"expected_revision": v1.Revision,
	})
	resp.expect(t, http.StatusOK)
	r.requireBytesGone(t, v1.ID)
	r.requireBytes(t, root.ID)
	if len(r.listImages(t)) != 3 {
		t.Fatalf("rows after variant delete = %d, want 3", len(r.listImages(t)))
	}

	// Group-delete strict decode, stale target, and missing targets.
	groupPath := v2Path + "/group-delete"
	resp = r.h.jsonReq(t, r.client, http.MethodPost, groupPath, map[string]any{
		"expected_revision": v2.Revision, "extra": true,
	})
	expectImageRowValidation(t, resp)
	resp = r.h.request(t, r.client, http.MethodPost, groupPath, nil, "application/json", nil)
	expectImageRowValidation(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, otherPath+"/group-delete", map[string]any{
		"expected_revision": other.Revision - 1,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != other.ID || cur.Revision != other.Revision {
		t.Fatalf("stale group-delete current = %+v", cur)
	}
	resp = r.h.jsonReq(t, r.client, http.MethodPost, r.imagePath("missing")+"/group-delete", map[string]any{
		"expected_revision": 1,
	})
	expectImageRowNotFound(t, resp)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, "/chats/missing/images/"+v2.ID+"/group-delete", map[string]any{
		"expected_revision": 1,
	})
	expectImageRowNotFound(t, resp)

	// Group delete targeted at a variant removes root + direct variants in
	// deterministic (position, id) ascending order.
	v2Fresh := r.imageByID(t, v2.ID)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, groupPath, map[string]any{
		"expected_revision": v2Fresh.Revision,
	})
	resp.expect(t, http.StatusOK)
	expectNoStoragePathLeak(t, resp)
	if !strings.Contains(string(resp.Body), `"deleted_ids":[`) {
		t.Fatalf("group delete response missing deleted_ids array: %s", string(resp.Body))
	}
	var deleted httpapi.ChatImageGroupDeleteResponse
	resp.decode(t, &deleted)
	wantDeleted := []string{root.ID, v2.ID}
	if len(deleted.DeletedIDs) != len(wantDeleted) ||
		deleted.DeletedIDs[0] != wantDeleted[0] || deleted.DeletedIDs[1] != wantDeleted[1] {
		t.Fatalf("deleted_ids = %v, want %v", deleted.DeletedIDs, wantDeleted)
	}
	r.requireBytesGone(t, root.ID)
	r.requireBytesGone(t, v2.ID)
	r.requireBytes(t, other.ID)
	remaining := r.listImages(t)
	if len(remaining) != 1 || remaining[0].ID != other.ID {
		t.Fatalf("remaining images = %+v, want only %s", remaining, other.ID)
	}

	// Group delete on a single root returns that id and removes its bytes.
	otherFresh := r.imageByID(t, other.ID)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, otherPath+"/group-delete", map[string]any{
		"expected_revision": otherFresh.Revision,
	})
	resp.expect(t, http.StatusOK)
	var deletedSingle httpapi.ChatImageGroupDeleteResponse
	resp.decode(t, &deletedSingle)
	if len(deletedSingle.DeletedIDs) != 1 || deletedSingle.DeletedIDs[0] != other.ID {
		t.Fatalf("single-root group delete ids = %v", deletedSingle.DeletedIDs)
	}
	r.requireBytesGone(t, other.ID)
	if len(r.listImages(t)) != 0 {
		t.Fatalf("images after all deletes = %+v", r.listImages(t))
	}
}

type imageRowBlockingUpstream struct {
	server  *httptest.Server
	block   atomic.Bool
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func (u *imageRowBlockingUpstream) unblock() {
	u.once.Do(func() { close(u.release) })
}

func newImageRowBlockingUpstream(t *testing.T, png []byte) *imageRowBlockingUpstream {
	t.Helper()
	pngB64 := base64.StdEncoding.EncodeToString(png)
	u := &imageRowBlockingUpstream{entered: make(chan struct{}, 4), release: make(chan struct{})}
	u.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		if u.block.Load() {
			select {
			case u.entered <- struct{}{}:
			default:
			}
			select {
			case <-u.release:
			case <-r.Context().Done():
				return
			}
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"created": 1700000000,
			"data":    []any{map[string]any{"b64_json": pngB64}},
		})
	}))
	t.Cleanup(func() {
		u.unblock()
		u.server.Close()
	})
	return u
}

func TestChatImageRowActiveGuardRoutes(t *testing.T) {
	png := entityMediaTestPNG(t)
	upstream := newImageRowBlockingUpstream(t, png)
	upstream.block.Store(false)
	r := newImageRowHarnessForURL(t, upstream.server.URL, png)

	root := r.generateImage(t, "active-root", "cat")
	upstream.block.Store(true)
	resp := r.h.jsonReq(t, r.client, http.MethodPost, "/chats/"+r.chatID+"/actions",
		map[string]any{"type": "image.regenerate", "payload": map[string]any{
			"image_id": root.ID, "overrides": map[string]any{},
		}},
		map[string]string{"Idempotency-Key": "active-variant"})
	resp.expect(t, http.StatusAccepted)
	var submitted httpapi.ActionResponse
	resp.decode(t, &submitted)
	select {
	case <-upstream.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("blocking image provider was not reached")
	}

	var active httpapi.ChatImageResponse
	found := false
	for _, img := range r.listImages(t) {
		if img.ID != root.ID && (img.Status == "queued" || img.Status == "generating") {
			active = img
			found = true
		}
	}
	if !found {
		t.Fatalf("active variant row not found: %+v", r.listImages(t))
	}
	if active.Status != "generating" {
		t.Fatalf("active variant status = %q, want generating", active.Status)
	}
	activePath := r.imagePath(active.ID)

	// Update rejects the active row with a conflict carrying the current row.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, activePath, map[string]any{
		"expected_revision": active.Revision,
		"prompt":            "x", "negative": "", "focus": "",
	})
	resp.expect(t, http.StatusConflict)
	_, cur := decodeImageRowConflict(t, resp)
	if cur.ID != active.ID || cur.Status != "generating" || cur.Revision != active.Revision {
		t.Fatalf("active update conflict = %+v", cur)
	}

	// Anchor rejects the active row.
	resp = r.h.jsonReq(t, r.client, http.MethodPut, activePath+"/anchor", map[string]any{
		"expected_revision": active.Revision,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != active.ID || cur.Status != "generating" {
		t.Fatalf("active anchor conflict = %+v", cur)
	}

	// Move rejects the active row.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, activePath+"/move", map[string]any{
		"expected_revision": active.Revision,
		"before":            map[string]any{"kind": "image", "id": root.ID},
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != active.ID || cur.Status != "generating" {
		t.Fatalf("active move conflict = %+v", cur)
	}

	// Single delete rejects the active row.
	resp = r.h.jsonReq(t, r.client, http.MethodDelete, activePath, map[string]any{
		"expected_revision": active.Revision,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != active.ID || cur.Status != "generating" {
		t.Fatalf("active delete conflict = %+v", cur)
	}

	// Group delete rejects any active member (target root is ready).
	rootFresh := r.imageByID(t, root.ID)
	resp = r.h.jsonReq(t, r.client, http.MethodPost, r.imagePath(rootFresh.ID)+"/group-delete", map[string]any{
		"expected_revision": rootFresh.Revision,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != active.ID || cur.Status != "generating" {
		t.Fatalf("active member group-delete conflict = %+v", cur)
	}

	// Group delete rejects an active target.
	resp = r.h.jsonReq(t, r.client, http.MethodPost, activePath+"/group-delete", map[string]any{
		"expected_revision": active.Revision,
	})
	resp.expect(t, http.StatusConflict)
	_, cur = decodeImageRowConflict(t, resp)
	if cur.ID != active.ID || cur.Status != "generating" {
		t.Fatalf("active target group-delete conflict = %+v", cur)
	}

	// Active row and variant remain intact; no bytes leaked before completion.
	if got := r.imageByID(t, active.ID); got.Revision != active.Revision || got.Status != "generating" {
		t.Fatalf("active row mutated by rejected operations: %+v", got)
	}

	// Release the provider and let the job finish so cleanup is deterministic.
	upstream.unblock()
	deadline := time.Now().Add(10 * time.Second)
	for {
		respJob := r.h.jsonReq(t, r.client, http.MethodGet, "/jobs/"+submitted.JobID, nil)
		respJob.expect(t, http.StatusOK)
		var job httpapi.JobResponse
		respJob.decode(t, &job)
		if job.State == "done" {
			break
		}
		if job.State == "error" || job.State == "cancelled" {
			t.Fatalf("blocked image job settled %q: %+v", job.State, job)
		}
		if time.Now().After(deadline) {
			t.Fatalf("blocked image job did not finish: %+v", job)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if got := r.imageByID(t, active.ID); got.Status != "ready" {
		t.Fatalf("variant after job completion = %+v, want ready", got)
	}
}
