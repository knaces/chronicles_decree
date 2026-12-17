package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"
)

// sseHeartbeatInterval is the default interval between SSE heartbeat comment
// frames. Heartbeats keep the connection alive and never advance the event id.
const sseHeartbeatInterval = 15 * time.Second

var (
	errSSEClosed     = errors.New("httpapi: SSE stream is closed")
	errSSENotStarted = errors.New("httpapi: SSE stream is not started")
	errSSENoWriter   = errors.New("httpapi: SSE stream has no response writer")
)

// sseWriter is the single SSE frame writer used by action/job streams. It
// writes the standard event-stream headers once in Start, emits frames in the
// `id: <seq>\nevent: <name>\ndata: <single-line JSON>\n\n` shape (event line
// omitted when the name is empty, matching the legacy ui-state feed), and runs
// a comment heartbeat until Close or request-context cancellation. All writes
// are serialized by one mutex so the heartbeat and frame writers never
// interleave partial frames. Heartbeats never carry an id and never advance
// the sequence number.
type sseWriter struct {
	w         http.ResponseWriter
	ctx       context.Context
	heartbeat time.Duration

	mu        sync.Mutex
	flusher   http.Flusher
	started   bool
	closed    bool
	failed    error
	stop      chan struct{}
	done      chan struct{}
	closeOnce sync.Once
}

// newSSEWriter builds an SSE writer bound to a handler Call. heartbeat defaults
// to sseHeartbeatInterval and may be overridden on the unexported field before
// Start.
func newSSEWriter(c *Call) *sseWriter {
	var (
		w   http.ResponseWriter
		ctx context.Context
	)
	if c != nil {
		w = c.ResponseWriter
		ctx = c.Context
		if ctx == nil && c.Request != nil {
			ctx = c.Request.Context()
		}
	}
	if ctx == nil {
		ctx = context.Background()
	}
	return &sseWriter{w: w, ctx: ctx, heartbeat: sseHeartbeatInterval}
}

// Start writes the event-stream response headers, flushes them, and starts
// the heartbeat goroutine. Repeated calls are no-ops; a closed writer is not
// started.
func (s *sseWriter) Start() {
	if s == nil {
		return
	}
	s.mu.Lock()
	if s.closed || s.started || s.w == nil {
		s.mu.Unlock()
		return
	}
	header := s.w.Header()
	header.Set("Content-Type", "text/event-stream")
	header.Set("Cache-Control", "no-cache")
	header.Set("X-Accel-Buffering", "no")
	s.w.WriteHeader(http.StatusOK)
	if f, ok := s.w.(http.Flusher); ok {
		s.flusher = f
	}
	s.flushLocked()
	s.started = true
	s.stop = make(chan struct{})
	s.done = make(chan struct{})
	interval := s.heartbeat
	if interval <= 0 {
		interval = sseHeartbeatInterval
	}
	ctx, stop, done := s.ctx, s.stop, s.done
	s.mu.Unlock()
	go s.heartbeatLoop(ctx, interval, stop, done)
}

func (s *sseWriter) heartbeatLoop(ctx context.Context, interval time.Duration, stop, done chan struct{}) {
	defer close(done)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.writeComment("ping"); err != nil {
				return
			}
		}
	}
}

// Write emits one frame with a single-line compact JSON payload. The event
// line is omitted when event is empty so the legacy ui-state frame shape is
// preserved. It returns an error when the stream is not started, is closed,
// has already failed, or the underlying writer fails.
func (s *sseWriter) Write(seq int64, event string, payload any) error {
	if s == nil {
		return errSSENoWriter
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return s.WriteData(seq, event, data)
}

// WriteData emits one frame with pre-encoded JSON data. The JSON is compacted
// to a single line before framing; invalid JSON is rejected.
func (s *sseWriter) WriteData(seq int64, event string, data []byte) error {
	if s == nil {
		return errSSENoWriter
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, data); err != nil {
		return fmt.Errorf("httpapi: SSE data must be JSON: %w", err)
	}
	frame, err := sseFrame(seq, event, compact.Bytes())
	if err != nil {
		return err
	}
	return s.writeBytes(frame)
}

// WriteComment emits one SSE comment line (`: <text>\n\n`). Line breaks in
// text are flattened so the comment stays one line.
func (s *sseWriter) WriteComment(text string) error {
	return s.writeComment(sanitizeSSELine(text))
}

func (s *sseWriter) writeComment(text string) error {
	if s == nil {
		return errSSENoWriter
	}
	return s.writeBytes([]byte(": " + text + "\n\n"))
}

func (s *sseWriter) writeBytes(frame []byte) error {
	if s == nil {
		return errSSENoWriter
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.w == nil {
		return errSSENoWriter
	}
	if s.closed {
		return errSSEClosed
	}
	if s.failed != nil {
		return s.failed
	}
	if !s.started {
		return errSSENotStarted
	}
	if _, err := s.w.Write(frame); err != nil {
		s.failed = err
		return err
	}
	s.flushLocked()
	return nil
}

func (s *sseWriter) flushLocked() {
	if s.flusher != nil {
		s.flusher.Flush()
	}
}

// Close stops the heartbeat goroutine, waits for it to exit, and rejects all
// later writes. Close is idempotent.
func (s *sseWriter) Close() {
	if s == nil {
		return
	}
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		stop, done := s.stop, s.done
		s.mu.Unlock()
		if stop != nil {
			close(stop)
		}
		if done != nil {
			<-done
		}
	})
}

func sseFrame(seq int64, event string, data []byte) ([]byte, error) {
	if strings.ContainsAny(event, "\r\n") {
		return nil, errors.New("httpapi: SSE event name must not contain newlines")
	}
	var b bytes.Buffer
	_, _ = fmt.Fprintf(&b, "id: %d\n", seq)
	if event != "" {
		b.WriteString("event: ")
		b.WriteString(event)
		b.WriteByte('\n')
	}
	b.WriteString("data: ")
	b.Write(data)
	b.WriteString("\n\n")
	return b.Bytes(), nil
}

func sanitizeSSELine(text string) string {
	text = strings.ReplaceAll(text, "\r\n", " ")
	text = strings.ReplaceAll(text, "\r", " ")
	text = strings.ReplaceAll(text, "\n", " ")
	return text
}
