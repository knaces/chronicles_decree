// Candidate-delete route tests (C-2).
package httpapi_test

import (
	"bufio"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestDeleteCandidateRoute pins DELETE /chats/{id}/sync/slots/{slot}/candidates/
// {candidateID}: no request body, 200 {index,total}, 409 while a text job is
// live, and 404 for an unknown chat/slot/candidate.
func TestDeleteCandidateRoute(t *testing.T) {
	t.Parallel()

	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n")
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		once.Do(func() { close(started) })
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\" there\"}}]}\n\n")
		io.WriteString(w, "data: [DONE]\n\n")
	}))
	defer provider.Close()
	ts := pinChatServer(t, provider)

	// Unknown chat -> 404 (no live buffer to read).
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/999/sync/slots/main/candidates/main:0", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("unknown chat status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}

	req, err := http.NewRequest(http.MethodPost, ts.URL+"/chats/1/reply?stream=1", strings.NewReader(`{"text":"hi"}`))
	if err != nil {
		t.Fatalf("new reply request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("reply request: %v", err)
	}
	defer res.Body.Close()
	var releaseOnce sync.Once
	releaseProvider := func() { releaseOnce.Do(func() { close(release) }) }
	defer releaseProvider()

	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("provider stream did not start")
	}
	reader := bufio.NewReader(res.Body)
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatalf("read reply stream: %v", err)
		}
		if strings.HasPrefix(line, "event: delta") {
			break
		}
	}

	// A live text job owns the buffer: the delete is refused.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/sync/slots/main/candidates/main:0", ""); r.StatusCode != http.StatusConflict {
		body, _ := io.ReadAll(r.Body)
		r.Body.Close()
		t.Fatalf("live delete = %d %s, want 409", r.StatusCode, body)
	} else {
		r.Body.Close()
	}

	releaseProvider()
	io.Copy(io.Discard, res.Body)
	res.Body.Close()

	// The committed reply leaves one candidate; deleting it removes the row.
	r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/sync/slots/main/candidates/main:0", "")
	if r.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(r.Body)
		r.Body.Close()
		t.Fatalf("delete candidate status = %d %s, want 200", r.StatusCode, body)
	}
	body := decodeBody(t, r)
	r.Body.Close()
	if body["index"].(float64) != 0 || body["total"].(float64) != 0 {
		t.Fatalf("delete candidate body = %v, want index=0 total=0", body)
	}

	// The slot is gone, so the same candidate is unknown.
	if r := doJSON(t, http.MethodDelete, ts.URL+"/chats/1/sync/slots/main/candidates/main:0", ""); r.StatusCode != http.StatusNotFound {
		r.Body.Close()
		t.Fatalf("repeat delete status = %d, want 404", r.StatusCode)
	} else {
		r.Body.Close()
	}
}
