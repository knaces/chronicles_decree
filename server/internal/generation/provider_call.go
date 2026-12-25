package generation

// provider_call.go owns the reply pipeline's provider chat stream call: it
// maps one resolved connection call onto the shared pre-delta retry helper in
// stream_retry.go and updates the stream gate.

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
)

type streamOutcome struct {
	raw        string
	responseID string
	canceled   bool
	// cutOff is set when a length limit ended a finished answer.
	cutOff bool
	err    error
}

// providerStreamAdapter exposes *provider.ChatStream through PreDeltaStream.
type providerStreamAdapter struct {
	stream *provider.ChatStream
}

// AdaptProviderStream exposes a *provider.ChatStream through PreDeltaStream
// for callers of StreamWithPreDeltaRetry (reply pipeline and guided executor).
func AdaptProviderStream(stream *provider.ChatStream) PreDeltaStream {
	return providerStreamAdapter{stream: stream}
}

func (s providerStreamAdapter) Next(ctx context.Context) (api.StreamEvent, error) {
	return s.stream.Next(ctx)
}

func (s providerStreamAdapter) Close() error {
	if s.stream == nil {
		return nil
	}
	return s.stream.Close()
}

func (s providerStreamAdapter) Meta() StreamMeta {
	if s.stream == nil {
		return StreamMeta{}
	}
	return StreamMeta{
		ResponseID:   s.stream.ResponseID,
		FinishReason: s.stream.FinishReason,
		FinalText:    s.stream.FinalText,
	}
}

// streamStageMessages opens one provider chat stream for messages and streams
// it into gate through the shared pre-delta retry helper. onOpen (when
// non-nil) runs once after the first successful OpenChat, before reading
// events.
func (r *replyRun) streamStageMessages(resolved ResolvedConnection, messages []api.Message, payload scroll.Payload, gate *streamGate, onOpen func() error, tag provider.CallTag) streamOutcome {
	settings, err := r.m.ProfileSettingsNow(r.ctx)
	if err != nil {
		if r.ctx.Err() != nil {
			return streamOutcome{canceled: true}
		}
		return streamOutcome{err: err}
	}
	tag.ChatID, tag.JobID, tag.PrefixHash = r.chatID, r.j.jobID(), payload.PrefixHash
	req := provider.OpenChatRequest{
		Tag:                tag,
		ConnectionID:       resolved.ConnectionID,
		Messages:           messages,
		Stream:             true,
		PreviousResponseID: payload.PreviousResponseID,
		PromptCacheKey:     payload.PromptCacheKey,
		Breakpoints:        payload.Breakpoints,
	}
	if payload.Budget != nil {
		req.ReplyReserve = payload.Budget.ReplyRoom
	}
	out := StreamWithPreDeltaRetry(PreDeltaCall{
		Context:     r.ctx,
		IdentityKey: resolved.Snapshot.ProviderIdentityKey,
		Adaptive:    settings.Adaptive,
		Open: func(ctx context.Context) (PreDeltaStream, error) {
			stream, err := r.m.providers.OpenChat(ctx, req)
			if err != nil {
				return nil, err
			}
			return AdaptProviderStream(stream), nil
		},
		OnOpen: onOpen,
		OnText: func(raw string) {
			if gate != nil {
				gate.Update(raw)
			}
		},
		OnReasoning: func(text string) {
			if gate != nil {
				r.j.emitReasoning(gate.stage, text)
			}
		},
		OnThrottled: func(attempt int, retryAfterSecs int64, network bool) {
			r.j.emitThrottled(attempt, retryAfterSecs, network)
		},
		Enter:        r.m.EnterPool,
		NoteThrottle: r.m.NoteThrottle,
		NoteSuccess:  r.m.NoteSuccess,
	})
	// A finished call without any text is a failure, not an empty success.
	if out.Err == nil && !out.Canceled && strings.TrimSpace(out.Raw) == "" {
		return streamOutcome{err: emptyReplyError(out.FinishReason)}
	}
	return streamOutcome{
		raw:        out.Raw,
		responseID: out.ResponseID,
		canceled:   out.Canceled,
		cutOff:     out.Err == nil && !out.Canceled && provider.OutputCapped(out.FinishReason),
		err:        out.Err,
	}
}

func emptyReplyError(finishReason string) error {
	reason := strings.TrimSpace(finishReason)
	if provider.OutputCapped(reason) {
		return &apperr.Error{Code: apperr.CodeUpstream, Message: "The length limit ended the reply before any text came; a reasoning model can spend all of it on thinking. Set a larger response size on the connection, or try again."}
	}
	if reason == "" {
		reason = "not reported"
	}
	return &apperr.Error{Code: apperr.CodeUpstream, Message: "model returned an empty reply (finish reason: " + reason + ")"}
}

func errorCodeMessage(err error) (string, string) {
	if err == nil {
		return "", ""
	}
	if ae, ok := apperr.From(err); ok {
		msg := strings.TrimSpace(ae.Message)
		if msg == "" {
			msg = ae.Error()
		}
		return string(ae.Code), msg
	}
	return string(apperr.CodeInternal), err.Error()
}
