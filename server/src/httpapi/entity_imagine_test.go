package httpapi_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/httpapi"
)

// TestCharacterImagineRoute pins the two-step entity generation path:
// profile image settings resolve, the driver runs, and the result becomes a
// generated gallery asset. No textgen connection is set, so the deterministic
// metadata prompt is used.
func TestCharacterImagineRoute(t *testing.T) {
	t.Parallel()
	var promptSeen string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Prompt string `json:"prompt"`
		}
		_ = json.Unmarshal(body, &req)
		promptSeen = req.Prompt
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[{"b64_json":"` + base64.StdEncoding.EncodeToString(testPNG) + `"}]}`))
	}))
	t.Cleanup(srv.Close)

	deps := newTestDeps(t, writeFixtureTree(t))
	ctx := context.Background()
	apiRow, err := deps.APIs.CreateAPI(ctx, api.API{
		Name: "mock", Connection: srv.URL, Protocol: "openai",
	})
	if err != nil {
		t.Fatalf("CreateAPI: %v", err)
	}
	conn, err := deps.APIs.CreateConnection(ctx, api.Connection{
		Type: "image", Name: "target", APIID: apiRow.ID, Provider: "mock",
		Config: &api.ConnectionConfig{
			Model:  "img-1",
			Params: map[string]any{api.SectionImage: map[string]any{"path": "/images/generations"}},
		},
	})
	if err != nil {
		t.Fatalf("CreateConnection: %v", err)
	}
	profile, err := deps.Users.Get(ctx)
	if err != nil {
		t.Fatalf("profile: %v", err)
	}
	profile.Name = "User"
	profile.Config = map[string]any{"image": map[string]any{"image_connection": float64(conn.ID)}}
	if _, err := deps.Users.Update(ctx, profile); err != nil {
		t.Fatalf("update profile: %v", err)
	}

	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	res := doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"Red hair."}}`)
	if res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create character = %d", res.StatusCode)
	}
	id := int64(decodeBody(t, res)["id"].(float64))
	res.Body.Close()

	res = doJSON(t, http.MethodPost,
		ts.URL+"/characters/"+strconv.FormatInt(id, 10)+"/images/generate", `{"prompt":"looking left","tags":["art"]}`)
	if res.StatusCode != http.StatusAccepted {
		res.Body.Close()
		t.Fatalf("generate = %d", res.StatusCode)
	}
	body := decodeBody(t, res)
	res.Body.Close()
	job := body["job"].(map[string]any)
	if job["kind"] != "entity_image" {
		t.Fatalf("job = %v", job)
	}
	waitJobDone(t, ts.URL, job["id"].(string))

	res = doJSON(t, http.MethodGet, ts.URL+"/characters/"+strconv.FormatInt(id, 10), "")
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		t.Fatalf("get character = %d", res.StatusCode)
	}
	body = decodeBody(t, res)
	res.Body.Close()
	images, _ := body["images"].([]any)
	if len(images) != 1 {
		t.Fatalf("images = %v", body["images"])
	}
	asset := images[0].(map[string]any)
	if asset["note"] == "" || !strings.Contains(promptSeen, "Portrait of Mira") ||
		!strings.Contains(promptSeen, "looking left") {
		t.Fatalf("asset = %v, prompt = %q", asset, promptSeen)
	}
	tags, _ := asset["tags"].([]any)
	if len(tags) != 2 || tags[0] != "generated" || tags[1] != "art" {
		t.Fatalf("tags = %v", tags)
	}
}

// waitJobDone polls the generic job route until the job reaches a terminal
// state; execution errors are reported with the job's message.
func waitJobDone(t *testing.T, baseURL, jobID string) map[string]any {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		res := doJSON(t, http.MethodGet, baseURL+"/jobs/"+jobID, "")
		body := decodeBody(t, res)
		res.Body.Close()
		job, _ := body["job"].(map[string]any)
		switch job["state"] {
		case "done":
			return job
		case "error", "cancelled":
			t.Fatalf("job %s = %v (%v)", jobID, job["state"], job["error"])
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("job %s did not finish", jobID)
	return nil
}

// TestImagineRouteRequiresConnection pins the not-configured error before
// any provider call.
func TestImagineRouteRequiresConnection(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)
	res := doJSON(t, http.MethodPost, ts.URL+"/characters",
		`{"name":"Mira","description":{"content":"Red hair."}}`)
	id := int64(decodeBody(t, res)["id"].(float64))
	res.Body.Close()
	res = doJSON(t, http.MethodPost, ts.URL+"/characters/"+strconv.FormatInt(id, 10)+"/images/generate", `{}`)
	if res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("generate without connection = %d", res.StatusCode)
	}
	if body := decodeBody(t, res); body["code"] != "not_configured" {
		res.Body.Close()
		t.Fatalf("error code = %v", body["code"])
	}
	res.Body.Close()
}
