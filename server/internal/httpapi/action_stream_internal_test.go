package httpapi

import (
	"context"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
)

type stubEventSource struct {
	events []struct {
		seq   int64
		event string
		data  []byte
	}
	err  error
	idx  int
	done bool
}

func (s *stubEventSource) Next(ctx context.Context) (int64, string, []byte, error) {
	if s.idx < len(s.events) {
		ev := s.events[s.idx]
		s.idx++
		return ev.seq, ev.event, ev.data, nil
	}
	if s.err != nil {
		return 0, "", nil, s.err
	}
	return 0, "", nil, errTestEOF
}

func (s *stubEventSource) Close() {}

var errTestEOF = errors.New("EOF")

func TestPumpEventSourceFailureEmitsErrorThenTerminal(t *testing.T) {
	rec := httptest.NewRecorder()
	c := &Call{Context: context.Background(), ResponseWriter: rec}
	src := &stubEventSource{
		events: []struct {
			seq   int64
			event string
			data  []byte
		}{{seq: 1, event: "delta", data: []byte(`{"x":1}`)}},
		err: errors.New("stream read failed"),
	}
	if err := pumpEventSource(c, src); err != nil {
		t.Fatalf("pumpEventSource: %v", err)
	}
	if got := rec.Header().Get("Content-Type"); got != "text/event-stream" {
		t.Fatalf("Content-Type = %q", got)
	}
	if got := rec.Header().Get("X-Accel-Buffering"); got != "no" {
		t.Fatalf("X-Accel-Buffering = %q", got)
	}
	want := "id: 1\nevent: delta\ndata: {\"x\":1}\n\n" +
		"id: 2\nevent: error\ndata: {\"code\":\"internal\",\"error\":\"event stream failed\"}\n\n" +
		"id: 3\nevent: error\ndata: {\"code\":\"internal\",\"error\":\"event stream failed\"}\n\n"
	if got := rec.Body.String(); got != want {
		t.Fatalf("frames = %q, want %q", got, want)
	}
	if strings.Count(rec.Body.String(), "event: error") != 2 {
		t.Fatalf("failure frames = %q, want error event followed by terminal error", rec.Body.String())
	}
}
