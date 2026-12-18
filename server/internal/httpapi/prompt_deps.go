package httpapi

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
	vals "chronicles-decree/server/internal/values"
)

// DefaultPromptDeps returns the production PromptDeps closures backed by the
// open account space: tokenizer counts, read-only scroll previews, command
// execution, and compression lease/CAS routes. Every closure guards a nil
// space or manager with a typed error and never panics.
func DefaultPromptDeps() *PromptDeps {
	return &PromptDeps{
		CountTexts:      defaultCountTexts,
		ContextPreview:  defaultContextPreview,
		PayloadPreview:  defaultPayloadPreview,
		Command:         defaultPromptCommand,
		AcquireLease:    defaultAcquireLease,
		ReleaseLease:    defaultReleaseLease,
		WriteCompressed: defaultWriteCompressed,
	}
}

func defaultCountTexts(ctx context.Context, sp *space.Space, connectionID string, texts []string) ([]int, string, error) {
	if sp == nil || sp.Providers == nil {
		return nil, "", apperr.Internal(errors.New("prompt tokens: space is not configured"))
	}
	counter, err := sp.Providers.CounterForConnection(ctx, connectionID)
	if err != nil {
		return nil, "", err
	}
	counts := make([]int, len(texts))
	for i, text := range texts {
		counts[i] = counter.Count(text)
	}
	return counts, counter.Encoding(), nil
}

func defaultContextPreview(ctx context.Context, sp *space.Space, chatID string) (PromptContextResponse, error) {
	if sp == nil {
		return PromptContextResponse{}, apperr.Internal(errors.New("prompt context: space is not configured"))
	}
	preview, err := sp.ContextPreview(ctx, chatID)
	if err != nil {
		return PromptContextResponse{}, err
	}
	return promptContextResponseFrom(preview), nil
}

func defaultPayloadPreview(ctx context.Context, sp *space.Space, chatID string, req PromptPayloadRequest) (PromptPayloadResponse, error) {
	if sp == nil {
		return PromptPayloadResponse{}, apperr.Internal(errors.New("prompt payload: space is not configured"))
	}
	payload, err := sp.PayloadPreview(ctx, chatID, space.PromptPayloadPreviewOptions{
		Profile:      req.Profile,
		Surface:      req.Surface,
		Grouping:     req.Grouping,
		ScopeID:      req.ScopeID,
		ConnectionID: req.ConnID,
		Main:         req.Main,
	})
	if err != nil {
		return PromptPayloadResponse{}, err
	}
	return promptPayloadResponseFrom(payload), nil
}

func defaultPromptCommand(ctx context.Context, sp *space.Space, chatID, text string) (commands.Result, error) {
	if sp == nil {
		return commands.Result{}, apperr.Internal(errors.New("prompt commands: space is not configured"))
	}
	if sp.Commands == nil {
		return commands.Result{}, apperr.NotConfigured("command executor is not configured")
	}
	return sp.Commands.Execute(ctx, text, commands.RequestMeta{
		ChatID:  chatID,
		Context: commands.ContextComposer,
	})
}

func defaultAcquireLease(ctx context.Context, sp *space.Space, chatID, turnID, owner string, ttlMs int64) (compress.Lease, error) {
	if sp == nil {
		return compress.Lease{}, apperr.Internal(errors.New("compression lease: space is not configured"))
	}
	if sp.Chat == nil {
		return compress.Lease{}, apperr.NotConfigured("compression lease manager is not configured")
	}
	return sp.Chat.AcquireCompressionLease(ctx, chatID, turnID, owner, ttlMs)
}

func defaultReleaseLease(ctx context.Context, sp *space.Space, chatID, turnID, token string) error {
	if sp == nil {
		return apperr.Internal(errors.New("compression lease release: space is not configured"))
	}
	if sp.Chat == nil {
		return apperr.NotConfigured("compression lease release is not configured")
	}
	return sp.Chat.ReleaseCompressionLease(ctx, chatID, turnID, token)
}

func defaultWriteCompressed(ctx context.Context, sp *space.Space, chatID, turnID, source, text, leaseToken, model string) (bool, error) {
	if sp == nil {
		return false, apperr.Internal(errors.New("compressed write: space is not configured"))
	}
	if sp.Chat == nil {
		return false, apperr.NotConfigured("compressed write is not configured")
	}
	return sp.Chat.WriteCompressed(ctx, chatID, turnID, source, text, leaseToken, model)
}

func promptContextResponseFrom(src space.PromptContextPreview) PromptContextResponse {
	out := PromptContextResponse{
		ChatID:             src.ChatID,
		Blocks:             vals.CloneSliceNonNil(src.Blocks),
		Main:               vals.CloneSliceNonNil(src.Main),
		Budget:             src.Budget,
		PrefixHash:         src.PrefixHash,
		PromptCacheKey:     src.PromptCacheKey,
		PreviousResponseID: src.PreviousResponseID,
		TokenEstimate:      src.TokenEstimate,
		Warnings:           vals.CloneSliceNonNil(src.Warnings),
		PartyPrompts:       promptPartyPrompts(src.PartyPrompts),
	}
	if src.LoreActivation != nil {
		out.LoreActivation = &PromptLoreActivation{
			Baked:     vals.CloneSliceNonNil(src.LoreActivation.Baked),
			Transient: vals.CloneSliceNonNil(src.LoreActivation.Transient),
			Appends:   vals.CloneSliceNonNil(src.LoreActivation.Appends),
			Deferred:  vals.CloneSliceNonNil(src.LoreActivation.Deferred),
			Dropped:   vals.CloneSliceNonNil(src.LoreActivation.Dropped),
			Budget:    src.LoreActivation.Budget,
			Used:      src.LoreActivation.Used,
			Warnings:  vals.CloneSliceNonNil(src.LoreActivation.Warnings),
		}
	}
	return out
}

func promptLoreActivationResponse(src *scroll.LoreActivation) *PromptLoreActivation {
	if src == nil {
		return nil
	}
	return &PromptLoreActivation{
		Baked:     vals.CloneSliceNonNil(src.Baked),
		Transient: vals.CloneSliceNonNil(src.Transient),
		Appends:   vals.CloneSliceNonNil(src.Appends),
		Deferred:  vals.CloneSliceNonNil(src.Deferred),
		Dropped:   vals.CloneSliceNonNil(src.Dropped),
		Budget:    src.Budget,
		Used:      src.Used,
		Warnings:  vals.CloneSliceNonNil(src.Warnings),
	}
}

func promptPayloadResponseFrom(src scroll.Payload) PromptPayloadResponse {
	return PromptPayloadResponse{
		ChatID:             src.ChatID,
		Profile:            src.Profile,
		Surface:            src.Surface,
		Grouping:           src.Grouping,
		ScopeID:            src.ScopeID,
		Blocks:             vals.CloneSliceNonNil(src.Blocks),
		Main:               vals.CloneSliceNonNil(src.Main),
		Budget:             src.Budget,
		LoreActivation:     promptLoreActivationResponse(src.LoreActivation),
		PrefixHash:         src.PrefixHash,
		PromptCacheKey:     src.PromptCacheKey,
		PreviousResponseID: src.PreviousResponseID,
		MainKey:            src.MainKey,
		TokenEstimate:      src.TotalTokens,
		TotalTokens:        src.TotalTokens,
		MaxWindow:          src.MaxWindow,
		RebuildTurns:       src.RebuildTurns,
		TurnsSinceRebuild:  src.TurnsSinceRebuild,
		Warnings:           vals.CloneSliceNonNil(src.Warnings),
		Cached:             src.Cached,
		Rebuilt:            src.Rebuilt,
	}
}

func promptPartyPrompts(src map[string]scroll.Payload) map[string]scroll.Payload {
	out := make(map[string]scroll.Payload, len(src))
	for key, payload := range src {
		payload.Blocks = vals.CloneSliceNonNil(payload.Blocks)
		out[key] = payload
	}
	return out
}
