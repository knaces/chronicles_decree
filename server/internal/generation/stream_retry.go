package generation

// stream_retry.go owns the shared pre-delta provider stream/retry seam used by
// both the reply pipeline and non-text executors (guided). It opens a provider
// chat stream, retries only pre-delta failures with provider.ErrorRetry
// classification and adaptive bounds, emits throttled events, accounts pool
// throttling exactly once per throttle, and returns the accumulated outcome.

import (
	"context"
	"errors"
	"io"
	"math"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
)

// StreamMeta is the terminal metadata exposed by an opened provider stream
// after done.
type StreamMeta struct {
	ResponseID   string
	FinishReason string
	FinalText    string
}

// PreDeltaStream is one opened provider chat stream. Next yields normalized
// events until done/EOF; Close releases the underlying response body.
type PreDeltaStream interface {
	Next(ctx context.Context) (api.StreamEvent, error)
	Close() error
	Meta() StreamMeta
}

// PreDeltaCall carries one provider chat call for the shared pre-delta
// stream/retry helper.
type PreDeltaCall struct {
	// Context bounds the call, retry sleeps, and stream reads.
	Context context.Context
	// IdentityKey selects the adaptive pool for throttle/success accounting.
	IdentityKey string
	// Adaptive holds the effective retry attempt bound and wait clamps.
	Adaptive AdaptiveSettings
	// Enter waits for room in the pool before every attempt; leave ends it.
	Enter func(ctx context.Context, identityKey string) (leave func(), err error)
	// Open opens one provider stream attempt.
	Open func(ctx context.Context) (PreDeltaStream, error)
	// OnOpen runs once after the first successful Open and before reading any
	// delta. An error aborts the call (pre-delta).
	OnOpen func() error
	// OnText receives the cumulative raw text after each text delta and after
	// the final-text fallback.
	OnText func(raw string)
	// OnReasoning receives each non-empty reasoning chunk during an attempt
	// (chunk semantics, not cumulative; raw model text, not gate-processed).
	OnReasoning func(text string)
	// OnThrottled records the throttled event and job retry fields; pool
	// accounting has already been applied by NoteThrottle.
	OnThrottled func(attempt int, retryAfterSecs int64, network bool)
	// NoteThrottle applies one throttle to the pool and returns the pool wait;
	// it is called once per throttle event.
	NoteThrottle func(identityKey string, retryAfter time.Duration, refused bool) time.Duration
	// NoteSuccess resets adaptive pool backoff after a successful open.
	NoteSuccess func(identityKey string)
}

// PreDeltaOutcome is the result of one shared pre-delta stream/retry call.
type PreDeltaOutcome struct {
	Raw          string
	ResponseID   string
	FinishReason string
	Citations    []api.Citation
	Canceled     bool
	Err          error
}

// StreamWithPreDeltaRetry opens a provider chat stream and retries retryable
// pre-delta failures within adaptive.max_attempts. Errors after the first
// non-empty text/reasoning delta are terminal and return the partial raw text
// (reasoning chunks are emitted raw through OnReasoning, never accumulated in
// the outcome). Pool throttling is applied once per retryable failure, the last
// one included, through NoteThrottle.
func StreamWithPreDeltaRetry(call PreDeltaCall) PreDeltaOutcome {
	ctx := call.Context
	if ctx == nil {
		ctx = context.Background()
	}
	call.Context = ctx
	adaptive := normalizeAdaptiveSettings(call.Adaptive)
	maxAttempts := adaptive.MaxAttempts
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	opened := false
	leave := func() {}
	defer func() { leave() }()
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if ctx.Err() != nil {
			return PreDeltaOutcome{Canceled: true}
		}
		if call.Enter != nil {
			done, err := call.Enter(ctx, call.IdentityKey)
			if err != nil {
				return PreDeltaOutcome{Canceled: true}
			}
			leave = sync.OnceFunc(done)
		}
		stream, err := call.Open(ctx)
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, context.Canceled) {
				return PreDeltaOutcome{Canceled: true}
			}
			retry, canceled := retryPreDeltaFailure(call, adaptive, err, attempt, leave)
			if canceled {
				return PreDeltaOutcome{Canceled: true}
			}
			if retry {
				continue
			}
			return PreDeltaOutcome{Err: err}
		}
		if call.NoteSuccess != nil && call.IdentityKey != "" {
			call.NoteSuccess(call.IdentityKey)
		}
		if !opened {
			if call.OnOpen != nil {
				if oerr := call.OnOpen(); oerr != nil {
					_ = stream.Close()
					return PreDeltaOutcome{
						Err:      oerr,
						Canceled: ctx.Err() != nil || errors.Is(oerr, context.Canceled),
					}
				}
			}
			opened = true
		}

		rawAttempt := ""
		respID := ""
		finishReason := ""
		var citations []api.Citation
		gotDelta := false
		done := false
		var readErr error
		for {
			ev, nerr := stream.Next(ctx)
			if nerr != nil {
				if errors.Is(nerr, io.EOF) {
					done = true
					break
				}
				readErr = nerr
				break
			}
			if ev.ResponseID != "" {
				respID = ev.ResponseID
			}
			if ev.FinishReason != "" {
				finishReason = ev.FinishReason
			}
			switch ev.Kind {
			case "text":
				if ev.Text != "" {
					rawAttempt += ev.Text
					gotDelta = true
					if call.OnText != nil {
						call.OnText(rawAttempt)
					}
				}
			case "reasoning":
				if ev.Text != "" {
					gotDelta = true
					if call.OnReasoning != nil {
						call.OnReasoning(ev.Text)
					}
				}
			case "citations":
				citations = append(citations, ev.Citations...)
			case "usage":
				// usage carries no visible text
			case "done":
				done = true
			case "error":
				if ev.Err != nil {
					readErr = ev.Err
				} else {
					msg := strings.TrimSpace(ev.Text)
					if msg == "" {
						msg = "upstream stream error"
					}
					readErr = &apperr.Error{Code: apperr.CodeUpstream, Message: msg}
				}
			}
			if done || readErr != nil {
				break
			}
		}
		var meta StreamMeta
		if stream != nil {
			meta = stream.Meta()
			_ = stream.Close()
		}
		responseID := firstNonEmptyString(respID, meta.ResponseID)
		if finishReason == "" {
			finishReason = meta.FinishReason
		}

		if readErr != nil {
			if ctx.Err() != nil || errors.Is(readErr, context.Canceled) {
				return PreDeltaOutcome{Raw: rawAttempt, ResponseID: responseID, FinishReason: finishReason, Canceled: true}
			}
			if !gotDelta {
				retry, canceled := retryPreDeltaFailure(call, adaptive, readErr, attempt, leave)
				if canceled {
					return PreDeltaOutcome{Canceled: true}
				}
				if retry {
					continue
				}
				return PreDeltaOutcome{Err: readErr}
			}
			return PreDeltaOutcome{Raw: rawAttempt, ResponseID: responseID, FinishReason: finishReason, Err: readErr}
		}
		if rawAttempt == "" && meta.FinalText != "" {
			rawAttempt = meta.FinalText
			if call.OnText != nil {
				call.OnText(rawAttempt)
			}
		}
		return PreDeltaOutcome{Raw: rawAttempt, ResponseID: responseID, FinishReason: finishReason, Citations: citations}
	}
	return PreDeltaOutcome{Err: &apperr.Error{Code: apperr.CodeUpstream, Message: "provider retry attempts exhausted"}}
}

func firstNonEmptyString(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// retryPreDeltaFailure classifies a pre-delta failure, applies one pool
// throttle, gives up the call's place in the pool, emits the throttled event,
// and sleeps before the next attempt. It
// reports retry=false when the failure is not retryable or attempts are
// exhausted.
func retryPreDeltaFailure(call PreDeltaCall, adaptive AdaptiveSettings, err error, failedAttempt int, leave func()) (retry bool, canceled bool) {
	ctx := call.Context
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
		return false, true
	}
	retryable, retryAfter := provider.ErrorRetry(err)
	if !retryable {
		return false, false
	}
	network := isNetworkFailure(err)
	poolWait := time.Duration(0)
	if call.NoteThrottle != nil && call.IdentityKey != "" {
		poolWait = call.NoteThrottle(call.IdentityKey, retryAfter, refused(err))
	}
	// After NoteThrottle, which counts the refused call among those in flight.
	leave()
	// The last refusal still slows the pool down for the other calls.
	if failedAttempt >= adaptive.MaxAttempts {
		return false, false
	}
	wait := computeRetryWait(adaptive, retryAfter, poolWait, failedAttempt)
	secs := int64(math.Ceil(wait.Seconds()))
	if call.OnThrottled != nil {
		call.OnThrottled(failedAttempt, secs, network)
	}
	if wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return false, true
		case <-timer.C:
			return true, false
		}
	}
	return true, false
}

// computeRetryWait returns max(provider retryAfter, pool wait), clamped by
// adaptive.max_retry_wait_secs, falling back to initial_cooldown * 2^(n-1)
// when both are zero.
func computeRetryWait(adaptive AdaptiveSettings, retryAfter, poolWait time.Duration, failedAttempt int) time.Duration {
	maxWait := time.Duration(adaptive.MaxRetryWaitSecs) * time.Second
	wait := retryAfter
	if poolWait > wait {
		wait = poolWait
	}
	if maxWait > 0 && wait > maxWait {
		wait = maxWait
	}
	if wait <= 0 && retryAfter <= 0 && adaptive.InitialCooldownSecs > 0 {
		backoff := time.Duration(adaptive.InitialCooldownSecs) * time.Second
		for i := 1; i < failedAttempt; i++ {
			if maxWait > 0 && backoff >= maxWait {
				break
			}
			backoff *= 2
		}
		if maxWait > 0 && backoff > maxWait {
			backoff = maxWait
		}
		wait = backoff
	}
	if wait < 0 {
		wait = 0
	}
	return wait
}

func isNetworkFailure(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var ue *api.UpstreamError
	if errors.As(err, &ue) {
		switch strings.ToLower(strings.TrimSpace(ue.Type)) {
		case "network", "timeout", "read", "non_sse":
			return true
		}
		if ue.Status == 0 {
			return true
		}
	}
	return false
}
