// SSE plumbing: event IDs, the wire format, and legacy chat replay.
// Job streams and the catch-up endpoint both emit through writeSSE.
package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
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

// replayEvents catches a client up: GET /chats/{id}/events?after=N (or
// Last-Event-ID header) streams buffered events and closes.
func (h *handlers) replayEvents(w http.ResponseWriter, r *http.Request) {
	chatID, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	after := int64(0)
	if raw := r.URL.Query().Get("after"); raw != "" {
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < 0 {
			writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid after"})
			return
		}
		after = v
	} else if hdr := r.Header.Get("Last-Event-ID"); hdr != "" {
		if v, err := strconv.ParseInt(hdr, 10, 64); err == nil && v >= 0 {
			after = v
		}
	}

	sseHeaders(w)
	w.WriteHeader(http.StatusOK)
	for _, ev := range h.deps.Chats.ReplayJobEvents(chatID, after) {
		if err := writeJobEvent(w, ev); err != nil {
			return
		}
	}
}
