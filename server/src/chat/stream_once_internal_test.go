package chat

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/storage"
)

// stubStream emits scripted deltas and returns returnFinal verbatim, so a test
// can prove the helper's empty-final raw fallback.
type stubStream struct {
	reasoning   []string
	chunks      []string
	returnFinal string
}

func (s *stubStream) Stream(_ context.Context, _ api.ResolvedConnection, _ string,
	_ []api.Message, _ api.ChatOptions, onDelta func(api.Delta) error) (string, error) {
	for _, r := range s.reasoning {
		if err := onDelta(api.Delta{Reasoning: r}); err != nil {
			return "", err
		}
	}
	for _, c := range s.chunks {
		if err := onDelta(api.Delta{Text: c}); err != nil {
			return "", err
		}
	}
	return s.returnFinal, nil
}

// TestStreamOnceReasoningAndRawFinal pins the shared loop's per-call
// invariants: party reasoning events, stitched text deltas, captured
// reasoning, and the raw fallback when the transport reports no final text.
func TestStreamOnceReasoningAndRawFinal(t *testing.T) {
	t.Parallel()
	store, err := storage.Open(t.TempDir())
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	m := New(store, nil, nil, nil)
	m.SetReplyDeps(&stubStream{
		reasoning: []string{"think ", "first"},
		chunks:    []string{"hel", "lo"},
	}, nil)

	gen := &generation{rc: api.ResolvedConnection{}, opts: api.ChatOptions{}}
	var events []ReplyEvent
	final, err := m.streamOnce(context.Background(), 0, gen, nil,
		streamSpec{Member: StreamPartyGroup, Party: true},
		func(e ReplyEvent) error {
			events = append(events, e)
			return nil
		})
	if err != nil {
		t.Fatalf("streamOnce: %v", err)
	}
	if final != "hello" {
		t.Fatalf("final = %q, want raw stitched text", final)
	}
	if gen.reasoning != "think first" {
		t.Fatalf("reasoning = %q, want captured thinking", gen.reasoning)
	}
	var reasoning, deltas int
	var text strings.Builder
	for _, e := range events {
		switch e.Kind {
		case ReplyEventPartyReasoning:
			reasoning++
		case ReplyEventPartyDelta:
			deltas++
			text.WriteString(e.Text)
		}
	}
	if reasoning != 2 || deltas != 2 || text.String() != "hello" {
		t.Fatalf("events: reasoning=%d deltas=%d text=%q", reasoning, deltas, text.String())
	}
}
