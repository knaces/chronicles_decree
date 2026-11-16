package httpapi_test

import (
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/httpapi"
)

// TestImageRoutes pins the manual image flow: settings -> queue ->
// asset bytes -> delete.
func TestImageRoutes(t *testing.T) {
	t.Parallel()

	providerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/chat/completions"):
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"a knight in a forest\"}}]}\n\n")
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
		case strings.HasSuffix(r.URL.Path, "/images/generations"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]string{{"b64_json": base64.StdEncoding.EncodeToString([]byte("image-bytes"))}},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer providerSrv.Close()

	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	// Chat connection (id 1).
	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"type":"chat","connection":"`+providerSrv.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat api: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"chat","api_id":1,"config":{"model":"chat-model"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat connection: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	// Image target connection (id 2).
	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"type":"image","connection":"`+providerSrv.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create image api: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"type":"image","name":"image","provider":"mock","api_id":2,"config":{"model":"img-1","params":{"image":{"path":"/images/generations"}}}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create image connection: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats",
		`{"universe":"CYOA","connection_id":1}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	// A chat with no image target rejects the manual request.
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/images", `{}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("unconfigured image status = %d, want 400", res.StatusCode)
	} else {
		res.Body.Close()
	}

	if res := doJSON(t, http.MethodPatch, ts.URL+"/chats/1",
		`{"image":{"image_connection":2,"image_text_connection":1}}`); res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("image settings: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/images", `{}`)
	if res.StatusCode != http.StatusAccepted {
		res.Body.Close()
		t.Fatalf("start image status = %d", res.StatusCode)
	}
	var started struct {
		Image struct {
			ID int64 `json:"id"`
		} `json:"image"`
		Job struct {
			ID string `json:"id"`
		} `json:"job"`
	}
	if err := json.NewDecoder(res.Body).Decode(&started); err != nil {
		res.Body.Close()
		t.Fatalf("decode start: %v", err)
	}
	res.Body.Close()
	if started.Image.ID == 0 || started.Job.ID == "" {
		t.Fatalf("start payload = %+v", started)
	}

	// Wait for the asset to materialize.
	deadline := time.Now().Add(5 * time.Second)
	var listed struct {
		Images []struct {
			ID     int64  `json:"id"`
			Status string `json:"status"`
			URL    string `json:"url"`
			Prompt string `json:"prompt"`
		} `json:"images"`
	}
	for {
		res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/images", "")
		_ = json.NewDecoder(res.Body).Decode(&listed)
		res.Body.Close()
		if len(listed.Images) == 1 && listed.Images[0].Status == "ready" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("image did not become ready: %+v", listed.Images)
		}
		time.Sleep(25 * time.Millisecond)
	}
	img := listed.Images[0]
	if img.Prompt != "a knight in a forest" {
		t.Fatalf("prompt = %q", img.Prompt)
	}
	if img.URL != "/chats/1/images/1" {
		t.Fatalf("url = %q", img.URL)
	}

	asset := doJSON(t, http.MethodGet, ts.URL+img.URL, "")
	data, _ := io.ReadAll(asset.Body)
	asset.Body.Close()
	if asset.StatusCode != http.StatusOK || string(data) != "image-bytes" {
		t.Fatalf("asset = %d %q", asset.StatusCode, data)
	}
	if ct := asset.Header.Get("Content-Type"); ct != "image/png" {
		t.Fatalf("asset content type = %q", ct)
	}

	if res := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/images/1", ""); res.StatusCode != http.StatusNoContent {
		res.Body.Close()
		t.Fatalf("delete image status = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	res = doJSON(t, http.MethodGet, ts.URL+"/chats/1/images", "")
	_ = json.NewDecoder(res.Body).Decode(&listed)
	res.Body.Close()
	if len(listed.Images) != 0 {
		t.Fatalf("images after delete = %+v", listed.Images)
	}
	if res := doJSON(t, http.MethodGet, ts.URL+"/chats/1/images/1", ""); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("deleted asset status = %d, want 404", res.StatusCode)
	} else {
		res.Body.Close()
	}
}
