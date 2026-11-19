package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/src/httpapi"
)

// codeOf decodes an error body and returns its machine code.
func codeOf(t *testing.T, res *http.Response) string {
	t.Helper()
	body := decodeBody(t, res)
	code, _ := body["code"].(string)
	return code
}

// TestErrorCodes pins the machine-readable error surface: writeError
// sentinels, status-derived codes for hand-written bodies, and the
// not_configured code the UI routes to the connection guide.
func TestErrorCodes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t)
	t.Cleanup(ts.Close)

	// Hand-written path error: status-derived validation code.
	if res := doJSON(t, http.MethodGet, ts.URL+"/chats/nope", ""); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("bad id status = %d", res.StatusCode)
	} else if code := codeOf(t, res); code != "validation" {
		t.Fatalf("bad id code = %q", code)
	} else {
		res.Body.Close()
	}

	// writeError mapping: missing resource.
	if res := doJSON(t, http.MethodGet, ts.URL+"/chats/999", ""); res.StatusCode != http.StatusNotFound {
		res.Body.Close()
		t.Fatalf("missing chat status = %d", res.StatusCode)
	} else if code := codeOf(t, res); code != "not_found" {
		t.Fatalf("missing chat code = %q", code)
	} else {
		res.Body.Close()
	}

	// A chat with no connection: reply is a settings precondition.
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats", `{"universe":"CYOA"}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create chat = %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply", `{"text":"hi"}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("reply status = %d", res.StatusCode)
	} else if code := codeOf(t, res); code != "not_configured" {
		t.Fatalf("reply code = %q", code)
	} else {
		res.Body.Close()
	}

	// An image request with no image target.
	if res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/images", `{}`); res.StatusCode != http.StatusBadRequest {
		res.Body.Close()
		t.Fatalf("image status = %d", res.StatusCode)
	} else if code := codeOf(t, res); code != "not_configured" {
		t.Fatalf("image code = %q", code)
	} else {
		res.Body.Close()
	}
}

// TestJobErrorEventCarriesCode pins that the SSE error event carries the
// same machine code as the HTTP error body.
func TestJobErrorEventCarriesCode(t *testing.T) {
	t.Parallel()

	providerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, `{"error":"nope"}`, http.StatusUnauthorized)
	}))
	defer providerSrv.Close()

	deps := newTestDeps(t, writeFixtureTree(t))
	mux := http.NewServeMux()
	httpapi.Mount(mux, deps)
	ts := httptest.NewServer(mux)
	t.Cleanup(ts.Close)

	if res := doJSON(t, http.MethodPost, ts.URL+"/apis",
		`{"type":"chat","connection":"`+providerSrv.URL+`","protocol":"openai","config":{"auth_scheme":"none"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create api: %d", res.StatusCode)
	} else {
		res.Body.Close()
	}
	if res := doJSON(t, http.MethodPost, ts.URL+"/connections",
		`{"name":"test","provider":"mock","api_id":1,"config":{"model":"test-model"}}`); res.StatusCode != http.StatusCreated {
		res.Body.Close()
		t.Fatalf("create connection: %d", res.StatusCode)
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

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply", `{"text":"hi"}`)
	if res.StatusCode != http.StatusAccepted {
		res.Body.Close()
		t.Fatalf("reply status = %d", res.StatusCode)
	}
	var created struct {
		Job struct {
			ID string `json:"id"`
		} `json:"job"`
	}
	_ = json.NewDecoder(res.Body).Decode(&created)
	res.Body.Close()
	if created.Job.ID == "" {
		t.Fatal("missing job id")
	}

	// Wait for the terminal state, then read the replayable events.
	deadline := time.Now().Add(3 * time.Second)
	for {
		jobRes := doJSON(t, http.MethodGet, ts.URL+"/chats/1/jobs/"+created.Job.ID, "")
		var view struct {
			Job struct {
				State string `json:"state"`
			} `json:"job"`
		}
		_ = json.NewDecoder(jobRes.Body).Decode(&view)
		jobRes.Body.Close()
		if view.Job.State == "error" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("job state = %q, want error", view.Job.State)
		}
		time.Sleep(20 * time.Millisecond)
	}

	events := doJSON(t, http.MethodGet, ts.URL+"/chats/1/jobs/"+created.Job.ID+"/events?after=0", "")
	raw, _ := io.ReadAll(events.Body)
	events.Body.Close()
	text := string(raw)
	if !strings.Contains(text, "event: error") {
		t.Fatalf("missing error event:\n%s", text)
	}
	if !strings.Contains(text, `"code":"internal"`) {
		t.Fatalf("error event missing machine code:\n%s", text)
	}
}
