package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
)

// PayloadPreview is a dry-run of the next provider request (no turn is
// persisted, no secret is included).
type PayloadPreview struct {
	ConnectionID int64          `json:"connection_id,omitempty"`
	Provider     string         `json:"provider,omitempty"`
	Model        string         `json:"model,omitempty"`
	BaseURL      string         `json:"base_url,omitempty"`
	Stream       bool           `json:"stream"`
	Blocks       []scroll.Block `json:"blocks"`
	Messages     []api.Message  `json:"messages"`
	Body         map[string]any `json:"body,omitempty"`
	Warning      string         `json:"warning,omitempty"`
	// Kind, PrefixHash, TotalTokens, and PromptCacheKey identify the profile
	// shape the preview describes. TotalTokens is measured after trimming and
	// includes the draft; PrefixHash gates response-id reuse.
	Kind           scroll.ProfileKind `json:"kind"`
	PrefixHash     string             `json:"prefix_hash,omitempty"`
	TotalTokens    int                `json:"total_tokens"`
	PromptCacheKey string             `json:"prompt_cache_key,omitempty"`
	// TailTokens is the estimated size of the volatile/synthetic tail
	// (everything after the cached prefix), BudgetTrimmed is how many
	// history blocks the budget dropped, and BudgetOver reports that the
	// prompt still exceeds the window after trimming.
	TailTokens    int  `json:"tail_tokens"`
	BudgetTrimmed int  `json:"budget_trimmed,omitempty"`
	BudgetOver    bool `json:"budget_over,omitempty"`
	// Party holds the party-reaction previews (one per active member plus a
	// grouped prompt when applicable), so the shared cached prefix can be
	// inspected alongside the scene reply.
	Party []PartyPayloadPreview `json:"party,omitempty"`
}

// PartyPayloadPreview is one party-reaction prompt preview.
type PartyPayloadPreview struct {
	Label          string             `json:"label"`
	Member         int64              `json:"member,omitempty"`
	Kind           scroll.ProfileKind `json:"kind"`
	PrefixHash     string             `json:"prefix_hash,omitempty"`
	TotalTokens    int                `json:"total_tokens"`
	PromptCacheKey string             `json:"prompt_cache_key,omitempty"`
	Messages       []api.Message      `json:"messages"`
}

// PreviewPayload builds the scroll blocks, provider messages, and final
// request body for a draft prompt without appending it. The draft rides as a
// normal user block through the shared pipeline, so macros, inbound regex,
// and role merging behave exactly as in the real request.
func (m *Manager) PreviewPayload(ctx context.Context, chatID int64, text string) (PayloadPreview, error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return PayloadPreview{}, err
	}
	blocks := payload.Blocks
	if draft := strings.TrimSpace(text); draft != "" {
		blocks = append(append([]scroll.Block{}, payload.Blocks...), scroll.Block{
			Section: scroll.SectionVolatile, Source: scroll.SourceChatTurn,
			Name: "preview", Role: "user", Text: draft,
		})
	}
	prefixLen := 0
	for _, b := range payload.Blocks {
		if b.Section != scroll.SectionVolatile {
			prefixLen++
		}
	}
	rendered := m.renderMessages(ctx, chatID, blocks, prefixLen, payload.MaxWindow, regex.TargetUserMessage)
	blocks, budget := rendered.Blocks, rendered.Budget
	msgs := rendered.Messages

	preview := PayloadPreview{
		Blocks: blocks, Messages: msgs, Stream: true,
		Kind:           payload.Kind.Normalized(),
		PrefixHash:     payload.PrefixHash,
		TotalTokens:    budget.Total,
		PromptCacheKey: payload.PromptCacheKey,
		TailTokens:     budget.TailTokens, BudgetTrimmed: budget.Trimmed, BudgetOver: budget.Over,
	}
	gen, err := m.prepareGeneration(ctx, chatID)
	if err != nil {
		// Diagnostics stay useful without a usable connection; the warning is
		// the same error a reply would raise.
		preview.Warning = err.Error()
	} else {
		preview.ConnectionID = gen.rc.ID
		preview.Provider = gen.rc.Provider
		preview.Model = gen.rc.Model
		preview.BaseURL = gen.rc.Connection
		preview.Stream = gen.opts.Stream
		preview.Body = api.BuildBody(gen.rc, msgs, gen.opts)
	}
	if party, err := m.previewPartyPayloads(ctx, chatID); err == nil {
		preview.Party = party
	}
	return preview, nil
}

// previewPartyPayloads builds the party-reaction prompts for the debug
// inspector: one per active member plus the grouped prompt when the chat uses
// grouped reactions. They share the scene reply's cached prefix.
func (m *Manager) previewPartyPayloads(ctx context.Context, chatID int64) ([]PartyPayloadPreview, error) {
	settings, err := m.EffectivePartySettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if !settings.Enabled {
		return nil, nil
	}
	members := m.activeMembers(ctx, chatID)
	if len(members) == 0 {
		return nil, nil
	}
	out := make([]PartyPayloadPreview, 0, len(members)+1)
	for _, pm := range members {
		// Resolve the connection id exactly as generation does (member card >
		// chat override > profile default > chat) so the preview describes the
		// prompt that will actually run. The preview does not need the secret;
		// a stale inherited id falls back to the chat connection.
		connID := m.partyConnectionID(ctx, partyConnectionChoice(settings, &pm))
		built, err := m.partyMessages(ctx, chatID, settings, []partyMember{pm}, false, scroll.Main{Kind: scroll.MainContinue}, "", connID)
		if err != nil {
			continue
		}
		out = append(out, PartyPayloadPreview{
			Label:          "individual · " + identity.DisplayName(pm.Char.Name),
			Member:         pm.Row.ID,
			Kind:           built.payload.Kind.Normalized(),
			PrefixHash:     built.payload.PrefixHash,
			TotalTokens:    built.payload.TotalTokens,
			PromptCacheKey: built.payload.PromptCacheKey,
			Messages:       built.messages,
		})
	}
	if len(members) > 1 && settings.PartyResponse == PartyResponseGrouped {
		connID := m.partyConnectionID(ctx, partyConnectionChoice(settings, nil))
		if built, err := m.partyMessages(ctx, chatID, settings, members, true, scroll.Main{Kind: scroll.MainContinue}, "", connID); err == nil {
			out = append(out, PartyPayloadPreview{
				Label:          "grouped",
				Kind:           built.payload.Kind.Normalized(),
				PrefixHash:     built.payload.PrefixHash,
				TotalTokens:    built.payload.TotalTokens,
				PromptCacheKey: built.payload.PromptCacheKey,
				Messages:       built.messages,
			})
		}
	}
	return out, nil
}
