package httpapi

import (
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
)

// PromptContextResponse is GET /chats/{id}/context: the read-only effective
// prompt context preview (blocks, budget report, lore activation, cache hints,
// token estimate, warnings, and per-profile party prompts).
type PromptContextResponse struct {
	ChatID             string                    `json:"chat_id"`
	Blocks             []scroll.Block            `json:"blocks"`
	Main               []scroll.Block            `json:"main"`
	Budget             *scroll.BudgetReport      `json:"budget,omitempty"`
	LoreActivation     *PromptLoreActivation     `json:"lore_activation,omitempty"`
	PrefixHash         string                    `json:"prefix_hash"`
	PromptCacheKey     string                    `json:"prompt_cache_key"`
	PreviousResponseID string                    `json:"previous_response_id"`
	TokenEstimate      int                       `json:"token_estimate"`
	Warnings           []string                  `json:"warnings"`
	PartyPrompts       map[string]scroll.Payload `json:"party_prompts"`
}

// PromptLoreActivation summarizes which lore entries were baked, transient,
// appended, deferred, or dropped during one preview pull.
type PromptLoreActivation struct {
	Baked     []string `json:"baked"`
	Transient []string `json:"transient"`
	Appends   []string `json:"appends"`
	Deferred  []string `json:"deferred"`
	Dropped   []string `json:"dropped"`
	Budget    int      `json:"budget"`
	Used      int      `json:"used"`
	Warnings  []string `json:"warnings"`
}

// PromptPayloadRequest is POST /chats/{id}/payload. All fields are optional
// preview overrides; an omitted field inherits the chat/profile defaults.
type PromptPayloadRequest struct {
	Profile  scroll.ProfileKind  `json:"profile,omitempty"`
	Surface  promptscope.Surface `json:"surface,omitempty"`
	Grouping scroll.Grouping     `json:"grouping,omitempty"`
	ScopeID  string              `json:"scope_id,omitempty"`
	ConnID   string              `json:"conn_id,omitempty"`
	Main     *scroll.Main        `json:"main,omitempty"`
}

// PromptPayloadResponse is the read-only payload preview for one profile pull.
type PromptPayloadResponse struct {
	ChatID             string                `json:"chat_id"`
	Profile            scroll.ProfileKind    `json:"profile"`
	Surface            promptscope.Surface   `json:"surface"`
	Grouping           scroll.Grouping       `json:"grouping"`
	ScopeID            string                `json:"scope_id"`
	Blocks             []scroll.Block        `json:"blocks"`
	Main               []scroll.Block        `json:"main"`
	Budget             *scroll.BudgetReport  `json:"budget,omitempty"`
	LoreActivation     *PromptLoreActivation `json:"lore_activation,omitempty"`
	PrefixHash         string                `json:"prefix_hash"`
	PromptCacheKey     string                `json:"prompt_cache_key"`
	PreviousResponseID string                `json:"previous_response_id"`
	MainKey            string                `json:"main_key"`
	TokenEstimate      int                   `json:"token_estimate"`
	TotalTokens        int                   `json:"total_tokens"`
	MaxWindow          int                   `json:"max_window"`
	RebuildTurns       int                   `json:"rebuild_turns"`
	TurnsSinceRebuild  int                   `json:"turns_since_rebuild"`
	Warnings           []string              `json:"warnings"`
	Cached             bool                  `json:"cached"`
	Rebuilt            bool                  `json:"rebuilt"`
}

// PromptTokensRequest is POST /prompting/tokens.
type PromptTokensRequest struct {
	ConnectionID string   `json:"connection_id,omitempty"`
	Texts        []string `json:"texts"`
}

// PromptTokensResponse is the token count preview result.
type PromptTokensResponse struct {
	Counts   []int  `json:"counts"`
	Encoding string `json:"encoding"`
}

// PromptCommandsRequest is POST /chats/{id}/commands.
type PromptCommandsRequest struct {
	Text string `json:"text"`
}

// ProfileRegexResponse is GET and PUT /profile/regex.
type ProfileRegexResponse struct {
	Rules    regex.RuleSet `json:"rules"`
	Revision int64         `json:"revision"`
}

// ProfileRegexPutRequest is PUT /profile/regex with revision CAS.
type ProfileRegexPutRequest struct {
	ExpectedRevision int64         `json:"expected_revision"`
	Rules            regex.RuleSet `json:"rules"`
}

// PromptCompressionLeaseRequest is POST /chats/{id}/turns/{turnID}/compression-lease.
type PromptCompressionLeaseRequest struct {
	Owner string `json:"owner"`
	TTLMs int64  `json:"ttl_ms"`
}

// PromptCompressionLeaseResponse is the granted or refreshed lease token.
type PromptCompressionLeaseResponse struct {
	Token     string `json:"token"`
	ExpiresAt int64  `json:"expires_at"`
}

// PromptCompressionReleaseRequest is DELETE /chats/{id}/turns/{turnID}/compression-lease.
type PromptCompressionReleaseRequest struct {
	Token string `json:"token"`
}

// PromptCompressedWriteRequest is PUT /chats/{id}/turns/{turnID}/compressed.
type PromptCompressedWriteRequest struct {
	Source     string `json:"source"`
	Text       string `json:"text"`
	LeaseToken string `json:"lease_token,omitempty"`
	Model      string `json:"model,omitempty"`
}

// PromptNoContent is the response for a 204 route that writes no JSON body.
type PromptNoContent struct{}

// NoContent tells the edge to respond with 204 and an empty body.
func (PromptNoContent) NoContent() bool { return true }
