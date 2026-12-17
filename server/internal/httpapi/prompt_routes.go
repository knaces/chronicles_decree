package httpapi

import (
	"context"
	"net/http"

	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/space"
)

// PromptDeps carries the W3 prompting/scroll/compression seams the edge
// invokes. Production closures are wired by DefaultPromptDeps at composition;
// a nil field makes its routes return apperr.NotConfigured. Preview/count
// closures call no model provider and mutate nothing; Command executes
// committed-data mutations through owning managers, and compressed writes
// go through the compress CAS writer only.
type PromptDeps struct {
	CountTexts      func(ctx context.Context, sp *space.Space, connectionID string, texts []string) (counts []int, encoding string, err error)
	ContextPreview  func(ctx context.Context, sp *space.Space, chatID string) (PromptContextResponse, error)
	PayloadPreview  func(ctx context.Context, sp *space.Space, chatID string, req PromptPayloadRequest) (PromptPayloadResponse, error)
	Command         func(ctx context.Context, sp *space.Space, chatID string, text string) (commands.Result, error)
	AcquireLease    func(ctx context.Context, sp *space.Space, chatID, turnID, owner string, ttlMs int64) (compress.Lease, error)
	ReleaseLease    func(ctx context.Context, sp *space.Space, chatID, turnID, token string) error
	WriteCompressed func(ctx context.Context, sp *space.Space, chatID, turnID, source, text, leaseToken, model string) (written bool, err error)
}

// RegisterPromptRoutes registers the W3 preview, command, regex, and
// compression lease routes into reg. It is callable with zero Deps for
// metadata collection (docsgen); handlers are never invoked then.
func RegisterPromptRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, PromptContextResponse](reg, http.MethodGet, "/chats/{id}/context",
		"Preview the effective prompt context for a chat (read-only)", AccessSession, h.promptContext)

	Register[PromptPayloadRequest, PromptPayloadResponse](reg, http.MethodPost, "/chats/{id}/payload",
		"Preview one payload pull for a chat without storing state", AccessSession, h.promptPayload)

	Register[scroll.ShareDraftRequest, scroll.ShareDraftResponse](reg, http.MethodPost, "/scroll/shares",
		"Calculate stateless scroll budget shares for a context window", AccessSession, h.scrollShares)

	Register[PromptTokensRequest, PromptTokensResponse](reg, http.MethodPost, "/prompting/tokens",
		"Count tokens for texts using a connection tokenizer", AccessSession, h.promptTokens)

	Register[PromptCommandsRequest, commands.Result](reg, http.MethodPost, "/chats/{id}/commands",
		"Execute one composer slash command against committed chat data", AccessSession, h.promptCommands)

	Register[NoRequest, ProfileRegexResponse](reg, http.MethodGet, "/profile/regex",
		"Get profile prompt regex rules and config revision", AccessSession, h.getProfileRegex)

	Register[ProfileRegexPutRequest, ProfileRegexResponse](reg, http.MethodPut, "/profile/regex",
		"Replace profile prompt regex rules with revision CAS", AccessSession, h.putProfileRegex)

	Register[PromptCompressionLeaseRequest, PromptCompressionLeaseResponse](reg, http.MethodPost,
		"/chats/{id}/turns/{turnID}/compression-lease",
		"Acquire or refresh a compression lease for a committed turn", AccessSession, h.promptAcquireLease)

	Register[PromptCompressionReleaseRequest, Empty](reg, http.MethodDelete,
		"/chats/{id}/turns/{turnID}/compression-lease",
		"Release a compression lease when the token matches", AccessSession, h.promptReleaseLease)

	Register[PromptCompressedWriteRequest, PromptNoContent](reg, http.MethodPut,
		"/chats/{id}/turns/{turnID}/compressed",
		"Write compressed text with source/lease CAS (204; stale write is a no-op)", AccessSession, h.promptWriteCompressed)
}
