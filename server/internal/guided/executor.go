package guided

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/provider"
)

const (
	rawTailRunes      = 2048
	artifactEventKind = "guided"
)

// Executor implements generation.Executor for the guided job kind.
type Executor struct {
	m *Manager
}

// Executor returns the guided job executor registered at composition.
func (m *Manager) Executor() generation.Executor {
	return &Executor{m: m}
}

// Run executes one guided card job: resolve/render/fit, call the provider with
// pre-delta retries, extract and validate the artifact, and emit the guided
// artifact event. It never writes storage.
func (e *Executor) Run(ctx context.Context, job *generation.JobHandle) (map[string]any, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if job == nil {
		return nil, apperr.Internal(errors.New("guided: job handle is nil"))
	}
	payload, err := decodeCardPayloadMap(job.Payload())
	if err != nil {
		return nil, err
	}
	prepared, err := e.m.Prepare(ctx, Request{
		Kind:         payload.Kind,
		Brief:        payload.Brief,
		Template:     payload.Template,
		Schema:       payload.Schema,
		ConnectionID: payload.ConnectionID,
		Context:      payload.Context,
	})
	if err != nil {
		return nil, err
	}
	job.SetPhase("generating")
	out, err := e.stream(ctx, job, prepared)
	if err != nil {
		return nil, err
	}
	if out.canceled {
		return nil, context.Canceled
	}
	if isOutputCapFinishReason(out.finishReason) {
		return nil, invalidError(prepared.Kind, "truncated",
			"guided output was truncated by the output cap", out.raw,
			out.finishReason, out.responseID, true, "output_cap", nil)
	}
	artifact, failure := ExtractObject(out.raw)
	if failure != nil {
		return nil, invalidError(prepared.Kind, "malformed", failure.Message, out.raw,
			out.finishReason, out.responseID, failure.Truncated, failure.Cause, nil)
	}
	fieldErrors := prepared.Compiled.Validate(artifact)
	if len(fieldErrors) == 0 {
		if entry, ok := e.m.registry.get(prepared.Kind); ok && entry.spec.Validate != nil {
			fieldErrors = entry.spec.Validate(artifact)
		}
	}
	if len(fieldErrors) > 0 {
		return nil, invalidError(prepared.Kind, "validation_failed",
			"guided output did not match the kind contract", out.raw,
			out.finishReason, out.responseID, false, "", fieldErrors)
	}
	job.EmitArtifact(artifactEventKind, map[string]any{
		"kind":     prepared.Kind,
		"artifact": artifact,
	})
	return map[string]any{
		"kind":          prepared.Kind,
		"response_id":   out.responseID,
		"finish_reason": out.finishReason,
	}, nil
}

type streamResult struct {
	raw          string
	responseID   string
	finishReason string
	canceled     bool
}

func (e *Executor) stream(ctx context.Context, job *generation.JobHandle, prepared *Prepared) (streamResult, error) {
	if e.m.opts.Providers == nil {
		return streamResult{}, apperr.NotConfigured("guided provider manager is not configured")
	}
	if e.m.opts.ProfileSettings == nil {
		return streamResult{}, apperr.NotConfigured("guided profile settings are not configured")
	}
	settings, err := e.m.opts.ProfileSettings(ctx)
	if err != nil {
		return streamResult{}, err
	}
	req := provider.OpenChatRequest{
		ConnectionID: prepared.ConnectionID,
		Messages:     prepared.Messages,
		Stream:       true,
		Tag:          provider.CallTag{ChatID: job.ChatID(), JobID: job.ID(), Purpose: "guided"},
	}
	out := generation.StreamWithPreDeltaRetry(generation.PreDeltaCall{
		Context:     ctx,
		IdentityKey: prepared.Snapshot.ProviderIdentityKey,
		Adaptive:    settings.Adaptive,
		Open: func(ctx context.Context) (generation.PreDeltaStream, error) {
			stream, err := e.m.opts.Providers.OpenChat(ctx, req)
			if err != nil {
				return nil, err
			}
			return generation.AdaptProviderStream(stream), nil
		},
		OnThrottled: func(attempt int, retryAfterSecs int64, network bool) {
			job.EmitThrottled(attempt, retryAfterSecs, network)
		},
		Enter:        e.m.opts.EnterPool,
		NoteThrottle: e.m.opts.NoteThrottle,
		NoteSuccess:  e.m.opts.NoteSuccess,
	})
	if out.Canceled {
		return streamResult{canceled: true}, nil
	}
	if out.Err != nil {
		return streamResult{}, out.Err
	}
	return streamResult{
		raw:          out.Raw,
		responseID:   out.ResponseID,
		finishReason: out.FinishReason,
	}, nil
}

func isOutputCapFinishReason(reason string) bool {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "length", "max_tokens", "max_output_tokens", "max_length", "output_cap":
		return true
	default:
		return false
	}
}

// invalidError builds the typed guided_invalid (HTTP 422) error with D-144
// diagnostics. The raw output is truncated to a bounded tail and never trusted.
func invalidError(
	kind, reason, message, raw, finishReason, responseID string,
	truncated bool, truncationCause string,
	fieldErrors []FieldError,
) error {
	details := map[string]any{
		"kind":          kind,
		"reason":        reason,
		"message":       message,
		"raw_tail":      rawTail(raw),
		"finish_reason": finishReason,
		"response_id":   responseID,
		"truncated":     truncated,
	}
	if truncated {
		if truncationCause == "" {
			truncationCause = "unbalanced"
		}
		details["truncation_cause"] = truncationCause
	}
	if len(fieldErrors) > 0 {
		list := make([]map[string]any, 0, len(fieldErrors))
		for _, fe := range fieldErrors {
			list = append(list, map[string]any{"path": fe.Path, "message": fe.Message})
		}
		details["validation_errors"] = list
	}
	return apperr.New(apperr.CodeGuidedInvalid, "guided output is invalid", details)
}

func rawTail(raw string) string {
	runes := []rune(raw)
	if len(runes) <= rawTailRunes {
		return raw
	}
	return string(runes[len(runes)-rawTailRunes:])
}
