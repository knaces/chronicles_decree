package generation

import (
	"context"
	"errors"
	"io"
	"testing"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
)

type scriptedPreDeltaStream struct {
	events []api.StreamEvent
	err    error
	errAt  int
	meta   StreamMeta
	idx    int
	closed bool
}

func (s *scriptedPreDeltaStream) Next(ctx context.Context) (api.StreamEvent, error) {
	if s.err != nil && s.idx == s.errAt {
		s.idx++
		return api.StreamEvent{}, s.err
	}
	if s.idx >= len(s.events) {
		return api.StreamEvent{}, io.EOF
	}
	ev := s.events[s.idx]
	s.idx++
	return ev, nil
}

func (s *scriptedPreDeltaStream) Close() error {
	s.closed = true
	return nil
}

func (s *scriptedPreDeltaStream) Meta() StreamMeta { return s.meta }

func TestStreamWithPreDeltaRetryPreDeltaParity(t *testing.T) {
	var (
		opens, onOpen, onTextCalls int
		noteThrottles, noteSuccess int
		throttled                  []ThrottledPayload
		lastText                   string
	)
	attempts := 0
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:     context.Background(),
		IdentityKey: "pool-1",
		Adaptive: AdaptiveSettings{
			Enabled: true, MinConcurrency: 1, PoolMax: 4, IncrementTimerSecs: 60,
			InitialCooldownSecs: 0, MaxCooldownSecs: 60, MaxRetryWaitSecs: 60, MaxAttempts: 3,
		},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			attempts++
			switch attempts {
			case 1:
				return nil, &api.UpstreamError{Status: 429, Type: "rate_limit", Message: "slow", RetryAfter: 10 * time.Millisecond}
			case 2:
				return &scriptedPreDeltaStream{
					events: []api.StreamEvent{{Kind: "text", Text: "ignored"}},
					err:    &api.UpstreamError{Status: 503, Message: "retry"},
					errAt:  0,
				}, nil
			default:
				return &scriptedPreDeltaStream{
					events: []api.StreamEvent{{Kind: "text", Text: "hi"}, {Kind: "done", ResponseID: "resp-1"}},
					meta:   StreamMeta{ResponseID: "resp-1", FinalText: "hi"},
				}, nil
			}
		},
		OnOpen: func() error { onOpen++; return nil },
		OnText: func(raw string) {
			onTextCalls++
			lastText = raw
		},
		OnThrottled: func(attempt int, retryAfterSecs int64, network bool) {
			throttled = append(throttled, ThrottledPayload{Attempt: attempt, RetryAfter: retryAfterSecs, Network: network})
		},
		NoteThrottle: func(identityKey string, retryAfter time.Duration, network bool) time.Duration {
			noteThrottles++
			return 0
		},
		NoteSuccess: func(identityKey string) { noteSuccess++ },
	})
	if out.Err != nil || out.Canceled {
		t.Fatalf("outcome = %+v, want success", out)
	}
	if out.Raw != "hi" || out.ResponseID != "resp-1" {
		t.Fatalf("outcome raw/id = %q/%q", out.Raw, out.ResponseID)
	}
	if opens != 3 || onOpen != 1 {
		t.Fatalf("opens=%d onOpen=%d, want 3/1", opens, onOpen)
	}
	if noteThrottles != 2 || len(throttled) != 2 {
		t.Fatalf("throttle hook=%d events=%+v, want 2/2", noteThrottles, throttled)
	}
	if throttled[0].Attempt != 1 || throttled[0].RetryAfter != 1 || throttled[0].Network {
		t.Fatalf("first throttled = %+v, want attempt1 retry_after1 non-network", throttled[0])
	}
	if throttled[1].Attempt != 2 || throttled[1].RetryAfter != 0 || throttled[1].Network {
		t.Fatalf("second throttled = %+v, want attempt2 retry_after0", throttled[1])
	}
	if onTextCalls != 1 || lastText != "hi" {
		t.Fatalf("OnText calls=%d last=%q", onTextCalls, lastText)
	}
	if noteSuccess != 2 {
		t.Fatalf("NoteSuccess calls = %d, want 2 successful opens", noteSuccess)
	}

	// Non-retryable open error fails immediately without throttle accounting.
	noteThrottles = 0
	throttled = nil
	out = StreamWithPreDeltaRetry(PreDeltaCall{
		Context:     context.Background(),
		IdentityKey: "pool-1",
		Adaptive:    AdaptiveSettings{MaxAttempts: 3, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			return nil, apperr.New(apperr.CodeUpstream, "bad request", map[string]any{"retryable": false})
		},
		OnThrottled:  func(int, int64, bool) { t.Fatal("non-retryable failure emitted throttled") },
		NoteThrottle: func(string, time.Duration, bool) time.Duration { noteThrottles++; return 0 },
	})
	if out.Err == nil || !apperr.Is(out.Err, apperr.CodeUpstream) {
		t.Fatalf("non-retryable err = %v, want upstream", out.Err)
	}
	if noteThrottles != 0 {
		t.Fatalf("non-retryable opened pool throttle %d times", noteThrottles)
	}
}

func TestStreamWithPreDeltaRetryNetworkAndPostDelta(t *testing.T) {
	// Network pre-delta error sets the throttled network flag and retries.
	var throttled []ThrottledPayload
	opens := 0
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:  context.Background(),
		Adaptive: AdaptiveSettings{MaxAttempts: 2, InitialCooldownSecs: 0, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			if opens == 1 {
				return nil, &api.UpstreamError{Status: 0, Type: "network", Message: "dial failed"}
			}
			return &scriptedPreDeltaStream{events: []api.StreamEvent{{Kind: "text", Text: "ok"}, {Kind: "done"}}}, nil
		},
		OnThrottled: func(attempt int, retryAfterSecs int64, network bool) {
			throttled = append(throttled, ThrottledPayload{Attempt: attempt, RetryAfter: retryAfterSecs, Network: network})
		},
		NoteThrottle: func(string, time.Duration, bool) time.Duration { return 0 },
	})
	if out.Err != nil || out.Raw != "ok" || opens != 2 {
		t.Fatalf("network retry out=%+v opens=%d", out, opens)
	}
	if len(throttled) != 1 || !throttled[0].Network {
		t.Fatalf("network throttled = %+v, want network flag", throttled)
	}

	// Post-delta stream failure is terminal: no retry, partial raw returned.
	opens = 0
	throttled = nil
	postErr := &api.UpstreamError{Status: 500, Message: "broken mid-stream"}
	out = StreamWithPreDeltaRetry(PreDeltaCall{
		Context:  context.Background(),
		Adaptive: AdaptiveSettings{MaxAttempts: 3, InitialCooldownSecs: 0, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			return &scriptedPreDeltaStream{
				events: []api.StreamEvent{{Kind: "text", Text: "partial"}},
				err:    postErr,
				errAt:  1,
				meta:   StreamMeta{ResponseID: "resp-partial"},
			}, nil
		},
		OnThrottled: func(int, int64, bool) { t.Fatal("post-delta failure emitted throttled") },
		NoteThrottle: func(string, time.Duration, bool) time.Duration {
			t.Fatal("post-delta failure throttled pool")
			return 0
		},
	})
	if opens != 1 {
		t.Fatalf("post-delta opens = %d, want 1", opens)
	}
	if out.Err == nil || !errors.Is(out.Err, postErr) {
		t.Fatalf("post-delta err = %v, want %v", out.Err, postErr)
	}
	if out.Raw != "partial" || out.ResponseID != "resp-partial" {
		t.Fatalf("post-delta raw/id = %q/%q", out.Raw, out.ResponseID)
	}

	// In-band error event after a delta is post-delta terminal too.
	opens = 0
	out = StreamWithPreDeltaRetry(PreDeltaCall{
		Context:  context.Background(),
		Adaptive: AdaptiveSettings{MaxAttempts: 3, InitialCooldownSecs: 0, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			return &scriptedPreDeltaStream{events: []api.StreamEvent{{Kind: "text", Text: "a"}, {Kind: "error", Text: "boom"}}}, nil
		},
		NoteThrottle: func(string, time.Duration, bool) time.Duration {
			t.Fatal("post-delta error event throttled pool")
			return 0
		},
	})
	if opens != 1 || out.Err == nil || out.Raw != "a" {
		t.Fatalf("in-band post-delta out=%+v opens=%d", out, opens)
	}
}

func TestStreamWithPreDeltaRetryReasoningCallback(t *testing.T) {
	var chunks []string
	opens := 0
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:  context.Background(),
		Adaptive: AdaptiveSettings{MaxAttempts: 1, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			return &scriptedPreDeltaStream{events: []api.StreamEvent{
				{Kind: "reasoning", Text: ""},
				{Kind: "reasoning", Text: "think "},
				{Kind: "reasoning", Text: "hard"},
				{Kind: "text", Text: "hi"},
				{Kind: "done"},
			}}, nil
		},
		OnReasoning: func(text string) { chunks = append(chunks, text) },
	})
	if out.Err != nil || out.Canceled || out.Raw != "hi" || opens != 1 {
		t.Fatalf("outcome=%+v opens=%d, want success raw=hi", out, opens)
	}
	if len(chunks) != 2 || chunks[0] != "think " || chunks[1] != "hard" {
		t.Fatalf("reasoning chunks = %q, want per-chunk [think , hard] with empty skipped", chunks)
	}
}

func TestStreamWithPreDeltaRetryPostReasoningErrorTerminal(t *testing.T) {
	opens := 0
	var chunks []string
	postErr := &api.UpstreamError{Status: 500, Message: "broken after reasoning"}
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:  context.Background(),
		Adaptive: AdaptiveSettings{MaxAttempts: 3, InitialCooldownSecs: 0, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			return &scriptedPreDeltaStream{
				events: []api.StreamEvent{{Kind: "reasoning", Text: "thinking"}},
				err:    postErr,
				errAt:  1,
				meta:   StreamMeta{ResponseID: "resp-r"},
			}, nil
		},
		OnReasoning: func(text string) { chunks = append(chunks, text) },
		OnThrottled: func(int, int64, bool) { t.Fatal("post-reasoning failure emitted throttled") },
		NoteThrottle: func(string, time.Duration, bool) time.Duration {
			t.Fatal("post-reasoning failure throttled pool")
			return 0
		},
	})
	if opens != 1 {
		t.Fatalf("post-reasoning opens = %d, want 1 (no retry)", opens)
	}
	if !errors.Is(out.Err, postErr) || out.Canceled || out.Raw != "" || out.ResponseID != "resp-r" {
		t.Fatalf("post-reasoning outcome = %+v, want terminal error with response id", out)
	}
	if len(chunks) != 1 || chunks[0] != "thinking" {
		t.Fatalf("post-reasoning chunks = %q, want [thinking]", chunks)
	}
}

func TestStreamWithPreDeltaRetryPreReasoningRetry(t *testing.T) {
	opens := 0
	var chunks []string
	var throttled []ThrottledPayload
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:  context.Background(),
		Adaptive: AdaptiveSettings{MaxAttempts: 3, InitialCooldownSecs: 0, MaxRetryWaitSecs: 60},
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			opens++
			if opens == 1 {
				// Empty reasoning neither emits nor marks gotDelta; failure retries.
				return &scriptedPreDeltaStream{
					events: []api.StreamEvent{{Kind: "reasoning", Text: ""}},
					err:    &api.UpstreamError{Status: 503, Message: "retry"},
					errAt:  1,
				}, nil
			}
			return &scriptedPreDeltaStream{events: []api.StreamEvent{
				{Kind: "reasoning", Text: "kept"},
				{Kind: "text", Text: "hi"},
				{Kind: "done"},
			}}, nil
		},
		OnReasoning: func(text string) { chunks = append(chunks, text) },
		OnThrottled: func(attempt int, retryAfterSecs int64, network bool) {
			throttled = append(throttled, ThrottledPayload{Attempt: attempt, RetryAfter: retryAfterSecs, Network: network})
		},
		NoteThrottle: func(string, time.Duration, bool) time.Duration { return 0 },
	})
	if out.Err != nil || out.Canceled || out.Raw != "hi" || opens != 2 {
		t.Fatalf("pre-reasoning retry outcome=%+v opens=%d, want 2 with raw=hi", out, opens)
	}
	if len(throttled) != 1 || throttled[0].Attempt != 1 {
		t.Fatalf("pre-reasoning throttled = %+v, want one attempt-1 retry", throttled)
	}
	if len(chunks) != 1 || chunks[0] != "kept" {
		t.Fatalf("pre-reasoning chunks = %q, want only succeeded attempt [kept]", chunks)
	}
}

func TestComputeRetryWaitBackoffAndClamp(t *testing.T) {
	adaptive := AdaptiveSettings{
		InitialCooldownSecs: 2,
		MaxCooldownSecs:     5,
		MaxRetryWaitSecs:    5,
		MaxAttempts:         5,
	}
	if got := computeRetryWait(adaptive, 20*time.Second, 0, 1); got != 5*time.Second {
		t.Fatalf("retry-after clamp = %v, want 5s", got)
	}
	if got := computeRetryWait(adaptive, 0, 7*time.Second, 1); got != 5*time.Second {
		t.Fatalf("pool wait clamp = %v, want 5s", got)
	}
	if got := computeRetryWait(adaptive, 0, 0, 1); got != 2*time.Second {
		t.Fatalf("backoff attempt1 = %v, want 2s", got)
	}
	if got := computeRetryWait(adaptive, 0, 0, 2); got != 4*time.Second {
		t.Fatalf("backoff attempt2 = %v, want 4s", got)
	}
	if got := computeRetryWait(adaptive, 0, 0, 3); got != 5*time.Second {
		t.Fatalf("backoff attempt3 = %v, want clamped 5s", got)
	}
	if got := computeRetryWait(AdaptiveSettings{InitialCooldownSecs: 0, MaxRetryWaitSecs: 60}, 0, 0, 1); got != 0 {
		t.Fatalf("zero backoff = %v, want 0", got)
	}
}

// TestLastRefusalStillThrottlesThePool proves the attempt that gives up slows
// the pool down for other calls, without announcing another retry.
func TestLastRefusalStillThrottlesThePool(t *testing.T) {
	throttles := 0
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:     context.Background(),
		IdentityKey: "p",
		Adaptive:    AdaptiveSettings{MaxAttempts: 1},
		Open: func(context.Context) (PreDeltaStream, error) {
			return nil, &api.UpstreamError{Status: 429, Message: "slow"}
		},
		OnThrottled:  func(int, int64, bool) { t.Error("announced a retry that never comes") },
		NoteThrottle: func(string, time.Duration, bool) time.Duration { throttles++; return 0 },
	})
	if out.Err == nil || throttles != 1 {
		t.Fatalf("err = %v, throttles = %d, want an error and one throttle", out.Err, throttles)
	}
}
