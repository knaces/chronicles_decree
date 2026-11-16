// SSE plumbing: event IDs and the wire format. Job streams and the
// catch-up endpoint both emit through writeSSE.
package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
)

// sseEvent is one SSE wire event.
type sseEvent struct {
	ID    int64
	Event string
	Data  string // single-line JSON
}

// writeSSE sends one event and flushes.
func writeSSE(w http.ResponseWriter, ev sseEvent) error {
	if _, err := fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.ID, ev.Event, ev.Data); err != nil {
		return err
	}
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	return nil
}

// sseHeaders sets the streaming response headers (once).
func sseHeaders(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("Connection", "keep-alive")
	h.Set("X-Accel-Buffering", "no")
}

// jsonData marshals event payloads (single line).
func jsonData(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return `{}`
	}
	return string(b)
}
