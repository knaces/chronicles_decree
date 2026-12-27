package guided

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/generation"
	"chronicles-decree/server/internal/promptscope"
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
	prepared, err := e.m.Prepare(ctx, payload.request())
	if err != nil {
		return nil, err
	}
	job.SetPhase("generating")
	out, err := e.stream(ctx, job, prepared, payload.WebSearch)
	if err != nil {
		return nil, err
	}
	if out.canceled {
		return nil, context.Canceled
	}
	if provider.OutputCapped(out.finishReason) {
		return nil, invalidError(prepared.Kind, "truncated",
			"guided output was truncated by the output cap", out.raw,
			out.finishReason, out.responseID, true, "output_cap", nil)
	}
	artifact, failure := ExtractObject(out.raw)
	if failure != nil {
		return nil, invalidError(prepared.Kind, "malformed", failure.Message, out.raw,
			out.finishReason, out.responseID, failure.Truncated, failure.Cause, nil)
	}
	settleScopes(artifact)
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
	if entry, ok := e.m.registry.get(prepared.Kind); ok && payload.Style != "" {
		tagStyle(artifact, entry.spec.Styles, payload.Style)
	}
	row := map[string]any{
		"kind":     prepared.Kind,
		"artifact": artifact,
	}
	if pages := consulted(payload.Sources, out.citations); len(pages) > 0 {
		row["sources"] = pages
	}
	job.EmitArtifact(artifactEventKind, row)
	return map[string]any{
		"kind":          prepared.Kind,
		"response_id":   out.responseID,
		"finish_reason": out.finishReason,
	}, nil
}

// settleScopes drops the scope of an instruction when it is not one, so a model
// that gets it wrong still delivers: without a scope it is for everyone.
func settleScopes(artifact map[string]any) {
	for _, field := range []string{"instructions", "post_instructions"} {
		sets, _ := artifact[field].([]any)
		for _, item := range sets {
			set, ok := item.(map[string]any)
			if !ok {
				continue
			}
			var words []string
			switch raw := set["scope"].(type) {
			case string:
				words = []string{raw}
			case []any:
				for _, entry := range raw {
					word, _ := entry.(string)
					words = append(words, word)
				}
			}
			_, err := promptscope.NormalizeScope(words)
			if err != nil || len(words) == 0 || slices.Contains(words, "") {
				delete(set, "scope")
				continue
			}
			scope := make([]any, len(words))
			for i, word := range words {
				scope[i] = strings.ToLower(strings.TrimSpace(word))
			}
			set["scope"] = scope
		}
	}
}

// tagStyle gives an artifact the tag of the style it was written for, and takes
// away those of the others.
func tagStyle(artifact map[string]any, styles map[string]defaults.GuidedStyle, chosen string) {
	raw, _ := artifact["tags"].([]any)
	tags := make([]any, 0, len(raw)+1)
	for _, item := range raw {
		text, _ := item.(string)
		if !slices.ContainsFunc(slices.Collect(maps.Values(styles)), func(style defaults.GuidedStyle) bool {
			return strings.EqualFold(strings.TrimSpace(text), style.Tag)
		}) {
			tags = append(tags, item)
		}
	}
	artifact["tags"] = append(tags, styles[chosen].Tag)
}

type streamResult struct {
	raw          string
	responseID   string
	finishReason string
	citations    []api.Citation
	canceled     bool
}

func (e *Executor) stream(ctx context.Context, job *generation.JobHandle, prepared *Prepared, webSearch bool) (streamResult, error) {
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
		WebSearch:    webSearch,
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
		citations:    out.Citations,
	}, nil
}

// invalidError builds the typed guided_invalid (HTTP 422) error with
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
