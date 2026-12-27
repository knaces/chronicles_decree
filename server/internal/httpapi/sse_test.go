package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func newSSETestCall(rec *httptest.ResponseRecorder) *Call {
	return &Call{Context: context.Background(), ResponseWriter: rec}
}

// writtenSoFar reads the recorder under the writer's lock, because the
// heartbeat goroutine writes to it until Close returns.
func writtenSoFar(w *sseWriter, rec *httptest.ResponseRecorder) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return rec.Body.String()
}

func TestSSEWriterStartHeadersAndFrames(t *testing.T) {
	rec := httptest.NewRecorder()
	w := newSSEWriter(newSSETestCall(rec))
	w.Start()

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Type"); got != "text/event-stream" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if got := rec.Header().Get("X-Accel-Buffering"); got != "no" {
		t.Fatalf("X-Accel-Buffering = %q", got)
	}
	if !rec.Flushed {
		t.Fatal("Start did not flush headers")
	}

	if err := w.Write(1, "start", map[string]any{"job": "j1", "n": 2}); err != nil {
		t.Fatalf("Write event: %v", err)
	}
	if err := w.Write(2, "", map[string]string{"text": "hello"}); err != nil {
		t.Fatalf("Write data-only: %v", err)
	}
	if err := w.WriteData(3, "delta", []byte("{\n  \"text\": \"a\\nb\",\n  \"seq\": 3\n}")); err != nil {
		t.Fatalf("WriteData: %v", err)
	}
	w.Close()

	want := "id: 1\nevent: start\ndata: {\"job\":\"j1\",\"n\":2}\n\n" +
		"id: 2\ndata: {\"text\":\"hello\"}\n\n" +
		"id: 3\nevent: delta\ndata: {\"text\":\"a\\nb\",\"seq\":3}\n\n"
	if got := rec.Body.String(); got != want {
		t.Fatalf("frames = %q, want %q", got, want)
	}
}

func TestSSEWriterWriteCommentAndValidation(t *testing.T) {
	rec := httptest.NewRecorder()
	w := newSSEWriter(newSSETestCall(rec))
	w.Start()
	if err := w.WriteComment("note\nsecond"); err != nil {
		t.Fatalf("WriteComment: %v", err)
	}
	if err := w.WriteData(1, "bad\nname", []byte(`{}`)); err == nil {
		t.Fatal("newline event name accepted")
	}
	if err := w.WriteData(1, "ok", []byte("not json")); err == nil {
		t.Fatal("invalid JSON accepted")
	}
	w.Close()
	if got := rec.Body.String(); got != ": note second\n\n" {
		t.Fatalf("body = %q", got)
	}
}

func TestSSEWriterHeartbeatAndClose(t *testing.T) {
	rec := httptest.NewRecorder()
	w := newSSEWriter(newSSETestCall(rec))
	w.heartbeat = 5 * time.Millisecond
	w.Start()
	if err := w.Write(7, "delta", map[string]string{"text": "x"}); err != nil {
		t.Fatalf("Write: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(writtenSoFar(w, rec), ": ping\n\n") {
		if time.Now().After(deadline) {
			t.Fatalf("heartbeat not written; body = %q", writtenSoFar(w, rec))
		}
		time.Sleep(2 * time.Millisecond)
	}
	w.Close()
	body := rec.Body.String()
	if strings.Count(body, "id: ") != 1 {
		t.Fatalf("heartbeat advanced seq: %q", body)
	}
	time.Sleep(30 * time.Millisecond)
	if got := rec.Body.String(); got != body {
		t.Fatalf("heartbeat continued after Close: %q -> %q", body, got)
	}
	if err := w.Write(8, "delta", map[string]string{"text": "late"}); !errors.Is(err, errSSEClosed) {
		t.Fatalf("Write after Close err = %v, want errSSEClosed", err)
	}
	w.Close()
	if rec.Body.String() != body {
		t.Fatalf("body changed after Close/Write: %q", rec.Body.String())
	}
}

func TestSSEWriterHeartbeatStopsOnContextCancel(t *testing.T) {
	rec := httptest.NewRecorder()
	ctx, cancel := context.WithCancel(context.Background())
	w := newSSEWriter(&Call{Context: ctx, ResponseWriter: rec})
	w.heartbeat = 5 * time.Millisecond
	w.Start()
	deadline := time.Now().Add(2 * time.Second)
	for !strings.Contains(writtenSoFar(w, rec), ": ping\n\n") {
		if time.Now().After(deadline) {
			t.Fatal("heartbeat not written")
		}
		time.Sleep(2 * time.Millisecond)
	}
	cancel()
	// Close still returns promptly and stops the loop after context done.
	done := make(chan struct{})
	go func() {
		w.Close()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Close blocked after context cancel")
	}
}

func TestSSEWriterNotStartedAndFailedWriter(t *testing.T) {
	rec := httptest.NewRecorder()
	w := newSSEWriter(newSSETestCall(rec))
	if err := w.Write(1, "e", map[string]string{"a": "b"}); !errors.Is(err, errSSENotStarted) {
		t.Fatalf("Write before Start err = %v, want errSSENotStarted", err)
	}

	boom := errors.New("write failed")
	fw := &failingSSEWriter{header: http.Header{}, err: boom}
	wf := newSSEWriter(&Call{Context: context.Background(), ResponseWriter: fw})
	wf.Start()
	if err := wf.Write(1, "e", map[string]string{"a": "b"}); !errors.Is(err, boom) {
		t.Fatalf("Write err = %v, want boom", err)
	}
	if err := wf.Write(2, "e", map[string]string{"a": "b"}); !errors.Is(err, boom) {
		t.Fatalf("second Write err = %v, want boom", err)
	}
	wf.Close()
}

func TestSSEWriterConcurrentWriteAndHeartbeat(t *testing.T) {
	rec := httptest.NewRecorder()
	w := newSSEWriter(newSSETestCall(rec))
	w.heartbeat = time.Millisecond
	w.Start()
	var wg sync.WaitGroup
	const writers = 4
	const frames = 25
	for g := 0; g < writers; g++ {
		wg.Add(1)
		go func(base int64) {
			defer wg.Done()
			for i := 0; i < frames; i++ {
				if err := w.Write(base+int64(i), "delta", map[string]int{"i": i}); err != nil {
					t.Errorf("Write: %v", err)
					return
				}
			}
		}(int64(g * 1000))
	}
	wg.Wait()
	time.Sleep(10 * time.Millisecond)
	w.Close()
	body := rec.Body.String()
	if strings.Count(body, "id: ") != writers*frames {
		t.Fatalf("frame count = %d, want %d", strings.Count(body, "id: "), writers*frames)
	}
	if !strings.Contains(body, ": ping\n\n") {
		t.Fatalf("heartbeat missing from concurrent stream")
	}
	for _, chunk := range strings.Split(body, "\n\n") {
		if chunk == "" || strings.HasPrefix(chunk, ": ") {
			continue
		}
		if !strings.HasPrefix(chunk, "id: ") || !strings.Contains(chunk, "\ndata: ") {
			t.Fatalf("interleaved frame: %q", chunk)
		}
	}
}

type failingSSEWriter struct {
	header http.Header
	err    error
}

func (f *failingSSEWriter) Header() http.Header       { return f.header }
func (f *failingSSEWriter) WriteHeader(int)           {}
func (f *failingSSEWriter) Write([]byte) (int, error) { return 0, f.err }
func (f *failingSSEWriter) Flush()                    {}
