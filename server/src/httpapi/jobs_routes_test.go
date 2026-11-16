package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"chronicles-decree/server/src/httpapi"
)

// TestJobRoutes pins the JSON job submission + resumable attach shape.
func TestJobRoutes(t *testing.T) {
	t.Parallel()

	providerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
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
		`{"name":"test","provider":"mock","api_id":1,"config":{"model":"test-model","max_concurrency":2,"params":{"chat":{"stream":true}}}}`); res.StatusCode != http.StatusCreated {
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

	res := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply", `{"text":"hello","request_id":"r1"}`)
	if res.StatusCode != http.StatusAccepted {
		res.Body.Close()
		t.Fatalf("reply status = %d", res.StatusCode)
	}
	var created struct {
		Job struct {
			ID       string `json:"id"`
			State    string `json:"state"`
			Provider string `json:"provider"`
		} `json:"job"`
	}
	if err := json.NewDecoder(res.Body).Decode(&created); err != nil {
		res.Body.Close()
		t.Fatalf("decode job: %v", err)
	}
	res.Body.Close()
	if created.Job.ID == "" {
		t.Fatal("missing job id")
	}

	// A duplicate request id attaches to the same job.
	dup := doJSON(t, http.MethodPost, ts.URL+"/chats/1/reply", `{"text":"hello","request_id":"r1"}`)
	var dupBody struct {
		Job struct {
			ID string `json:"id"`
		} `json:"job"`
	}
	_ = json.NewDecoder(dup.Body).Decode(&dupBody)
	dup.Body.Close()
	if dupBody.Job.ID != created.Job.ID {
		t.Fatalf("dedupe job = %q, want %q", dupBody.Job.ID, created.Job.ID)
	}

	events := doJSON(t, http.MethodGet, ts.URL+"/chats/1/jobs/"+created.Job.ID+"/events?after=0", "")
	body, _ := io.ReadAll(events.Body)
	events.Body.Close()
	text := string(body)
	for _, want := range []string{"event: queued", "event: start", "event: delta", "event: done", "event: job_done"} {
		if !strings.Contains(text, want) {
			t.Fatalf("events missing %q:\n%s", want, text)
		}
	}

	commitAllGroups(t, ts.URL, "/chats/1")
	turns := doJSON(t, http.MethodGet, ts.URL+"/chats/1/turns", "")
	var listed struct {
		Turns []map[string]any `json:"turns"`
	}
	_ = json.NewDecoder(turns.Body).Decode(&listed)
	turns.Body.Close()
	if len(listed.Turns) != 2 {
		t.Fatalf("turns = %d, want user+assistant", len(listed.Turns))
	}
}
