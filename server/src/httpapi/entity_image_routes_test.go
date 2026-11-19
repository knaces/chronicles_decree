package httpapi_test

import (
	"bytes"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
	"chronicles-decree/server/src/universe"
)

// pngBytes returns a body http.DetectContentType reports as image/png.
func pngBytes(tag string) []byte {
	return append([]byte("\x89PNG\r\n\x1a\n"), []byte(tag)...)
}

func readAll(t *testing.T, res *http.Response) []byte {
	t.Helper()
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return body
}

// TestCharacterImageRoutes pins upload (raw + multipart), tagging, serving,
// primary reorder, MIME rejection, and delete.
func TestCharacterImageRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)

	res := doJSON(t, http.MethodPost, ts.URL+"/characters", `{"name":"Mira"}`)
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}
	id := int64(decodeBody(t, res)["id"].(float64))
	base := ts.URL + "/characters/" + strconv.FormatInt(id, 10)

	res = doRaw(t, http.MethodPost, base+"/images?tags=default&note=cover", "image/png", pngBytes("one"))
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("upload = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	images := body["images"].([]any)
	if len(images) != 1 {
		t.Fatalf("images = %v", body["images"])
	}
	first := images[0].(map[string]any)
	file := first["file"].(string)
	if first["note"] != "cover" {
		t.Fatalf("note = %v", first["note"])
	}

	res = doRaw(t, http.MethodGet, base+"/images/"+file, "", nil)
	if res.StatusCode != http.StatusOK || string(readAll(t, res)) != string(pngBytes("one")) {
		t.Fatalf("serve = %d", res.StatusCode)
	}

	// Multipart upload with a tags part.
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	part, err := writer.CreateFormFile("file", "two.png")
	if err != nil {
		t.Fatalf("form file: %v", err)
	}
	if _, err := part.Write(pngBytes("two")); err != nil {
		t.Fatalf("form write: %v", err)
	}
	if err := writer.WriteField("tags", "expression:happy,alt"); err != nil {
		t.Fatalf("form tags: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("form close: %v", err)
	}
	res = doRaw(t, http.MethodPost, base+"/images", writer.FormDataContentType(), buf.Bytes())
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("multipart upload = %d", res.StatusCode)
	}
	images = decodeBody(t, res)["images"].([]any)
	if len(images) != 2 {
		t.Fatalf("images after second = %v", images)
	}
	second := images[1].(map[string]any)["file"].(string)

	res = doJSON(t, http.MethodPatch, base+"/images/"+second, `{"tags":["expression:angry"],"note":"angry"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("patch = %d", res.StatusCode)
	}
	images = decodeBody(t, res)["images"].([]any)
	primary := images[0].(map[string]any)
	if primary["file"] != first["file"] {
		t.Fatalf("primary before reorder = %v", primary["file"])
	}

	res = doJSON(t, http.MethodPut, base+"/images/primary", `{"file":"`+second+`"}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("primary = %d", res.StatusCode)
	}
	if decodeBody(t, res)["images"].([]any)[0].(map[string]any)["file"] != second {
		t.Fatal("primary reorder did not apply")
	}

	// Non-image payloads are rejected.
	res = doRaw(t, http.MethodPost, base+"/images", "text/plain", []byte("not an image"))
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("text upload = %d", res.StatusCode)
	}
	// Path traversal-shaped names never reach the filesystem.
	res = doJSON(t, http.MethodPatch, base+"/images/..%2Fsecret", `{"note":"x"}`)
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("invalid file = %d", res.StatusCode)
	}

	res = doJSON(t, http.MethodDelete, base+"/images/"+second, "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("delete = %d", res.StatusCode)
	}
	images = decodeBody(t, res)["images"].([]any)
	if len(images) != 1 {
		t.Fatalf("images after delete = %v", images)
	}
	if res := doRaw(t, http.MethodGet, base+"/images/"+second, "", nil); res.StatusCode != http.StatusNotFound {
		t.Fatalf("serve deleted = %d", res.StatusCode)
	}
}

// TestUniverseImageRoutes pins upload/serve for a private card and rejection
// for a read-only template.
func TestUniverseImageRoutes(t *testing.T) {
	t.Parallel()
	deps := newTestDeps(t, writeFixtureTree(t))
	privateRoot := t.TempDir()
	overlay := universe.NewOverlay(deps.Universes.Root(), privateRoot)
	overlay.SetClock(fixedClock())
	if err := overlay.Load(); err != nil {
		t.Fatalf("load overlay: %v", err)
	}
	deps.Universes = overlay
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPut, ts.URL+"/universes/Scene",
		`{"name":"Scene","instructions":[{"name":"rules","instructions":"Narrate."}]}`)
	if res.StatusCode != http.StatusOK {
		t.Fatalf("create universe = %d", res.StatusCode)
	}
	name := decodeBody(t, res)["name"].(string)
	base := ts.URL + "/universes/" + name

	res = doRaw(t, http.MethodPost, base+"/images?tags=scene", "image/png", pngBytes("cover"))
	if res.StatusCode != http.StatusCreated {
		t.Fatalf("universe upload = %d", res.StatusCode)
	}
	file := decodeBody(t, res)["images"].([]any)[0].(map[string]any)["file"].(string)
	res = doRaw(t, http.MethodGet, base+"/images/"+file, "", nil)
	if res.StatusCode != http.StatusOK || string(readAll(t, res)) != string(pngBytes("cover")) {
		t.Fatalf("universe serve = %d", res.StatusCode)
	}

	// Template universes are read-only.
	res = doRaw(t, http.MethodPost, ts.URL+"/universes/CYOA/images", "image/png", pngBytes("no"))
	if res.StatusCode != http.StatusBadRequest {
		t.Fatalf("template upload = %d", res.StatusCode)
	}
	if !strings.Contains(string(readAll(t, res)), "read-only") {
		t.Fatal("template upload error should explain the read-only card")
	}

	res = doJSON(t, http.MethodDelete, base+"/images/"+file, "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("universe delete = %d", res.StatusCode)
	}
	if images, _ := decodeBody(t, res)["images"].([]any); len(images) != 0 {
		t.Fatalf("universe delete left images = %v", images)
	}
}
