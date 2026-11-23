package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/tokenizer"
)

// generation holds the resolved per-request dependencies.
type generation struct {
	rc     api.ResolvedConnection
	secret string
	opts   api.ChatOptions
	// reasoning collects the provider "thinking" of the most recent stream
	// call on this generation; it is reset before each call.
	reasoning string
	// The most recent stream call's timing and usage. Calls are sequential
	// within one generation, so the draft created immediately after a call
	// can read these values.
	streamStarted  time.Time
	streamFirst    time.Time
	streamFinished time.Time
	streamUsage    *api.Usage
	// streamResponseID is the provider response id from the most recent call
	// (empty when the provider does not return one).
	streamResponseID string
}

// beginStream resets the per-call timing/usage capture.
func (g *generation) beginStream() {
	g.streamStarted = time.Now()
	g.streamFirst = time.Time{}
	g.streamFinished = time.Time{}
	g.streamUsage = nil
	g.streamResponseID = ""
}

// noteDelta records usage and the first visible/reasoning token. It returns
// true when the delta was usage-only and must not be treated as content.
func (g *generation) noteDelta(d api.Delta) bool {
	if d.ResponseID != "" {
		g.streamResponseID = d.ResponseID
	}
	if d.Usage != nil {
		g.streamUsage = d.Usage
		return true
	}
	if d.Text != "" || d.Reasoning != "" {
		if g.streamFirst.IsZero() {
			g.streamFirst = time.Now()
		}
	}
	return false
}

func (g *generation) endStream() {
	g.streamFinished = time.Now()
}

// promptMetaFor builds the stored prompt metadata for the most recent stream
// call. Provider usage wins; the local tokenizer fills missing counts so every
// generated turn carries at least an estimate.
func (m *Manager) promptMetaFor(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, completion string) *storage.PromptMeta {
	if gen == nil {
		return nil
	}
	meta := &storage.PromptMeta{
		Model:        gen.rc.Model,
		ConnectionID: gen.rc.ID,
	}
	if !gen.streamStarted.IsZero() {
		meta.GeneratedAt = gen.streamStarted.UnixMilli()
	}
	if !gen.streamFinished.IsZero() {
		meta.FinishedAt = gen.streamFinished.UnixMilli()
		if !gen.streamStarted.IsZero() {
			meta.TimeToGenerateMS = gen.streamFinished.Sub(gen.streamStarted).Milliseconds()
		}
	}
	if !gen.streamFirst.IsZero() && !gen.streamStarted.IsZero() {
		meta.FirstTokenMS = gen.streamFirst.Sub(gen.streamStarted).Milliseconds()
	}

	source := "estimate"
	if u := gen.streamUsage; u != nil {
		meta.PromptTokens = u.PromptTokens
		meta.CompletionTokens = u.CompletionTokens
		meta.TotalTokens = u.TotalTokens
		meta.CacheReadTokens = u.CacheReadTokens
		meta.CacheCreationTokens = u.CacheCreationTokens
		source = "usage"
	}
	count := func(string) int { return 0 }
	if counter, err := tokenizer.ForConnection(gen.rc); err == nil && counter != nil {
		count = counter.Count
	} else if fallback := m.tokenCounter(ctx, chatID); fallback != nil {
		count = fallback
	}
	if meta.PromptTokens == 0 {
		for _, msg := range msgs {
			meta.PromptTokens += count(msg.Content)
		}
	}
	if meta.CompletionTokens == 0 && completion != "" {
		meta.CompletionTokens = count(completion)
	}
	if meta.TotalTokens == 0 {
		meta.TotalTokens = meta.PromptTokens + meta.CompletionTokens
	}
	meta.Source = source
	if m.storePayloadEnabled(ctx) {
		body := api.BuildBody(gen.rc, msgs, gen.opts)
		if raw, err := json.Marshal(body); err == nil {
			meta.RequestBytes = len(raw)
			if len(raw) <= 1<<20 {
				meta.Request = raw
			} else {
				meta.RequestTruncated = true
			}
		}
	}
	return meta
}

// storePayloadEnabled reads the opt-in debug setting.
func (m *Manager) storePayloadEnabled(ctx context.Context) bool {
	if m.users == nil {
		return false
	}
	profile, err := m.users.Get(ctx)
	if err != nil || profile.Config == nil {
		return false
	}
	debug, ok := profile.Config["debug"].(map[string]any)
	if !ok {
		return false
	}
	if enabled, _ := debug["store_payload"].(bool); enabled {
		return true
	}
	enabled, _ := debug["storePayload"].(bool)
	return enabled
}

// prepareGeneration resolves the chat connection.
func (m *Manager) prepareGeneration(ctx context.Context, chatID int64) (*generation, error) {
	return m.prepareGenerationFor(ctx, chatID, 0)
}

// prepareGenerationFor resolves a connection id (0 = chat connection) for a
// chat use.
func (m *Manager) prepareGenerationFor(ctx context.Context, chatID, connID int64) (*generation, error) {
	if connID < 1 {
		settings, err := m.store.GetUniverseSettings(ctx, chatID)
		if err != nil {
			return nil, err
		}
		connID, _ = parseInt64(settings[SettingConnection])
	}
	if connID < 1 {
		return nil, fmt.Errorf("%w: chat has no connection configured", apperr.ErrNotConfigured)
	}
	return m.resolveConnection(ctx, connID, useChat)
}

// buildMessagesForGeneration builds the normal universe reply payload
// (user response kind). Deferred party turns are already committed to
// history by AppendTurn and get a transient notice instead.
func (m *Manager) buildMessagesForGeneration(ctx context.Context, chatID int64) ([]api.Message, error) {
	msgs, _, err := m.universeResponseMessages(ctx, chatID, universeResponseUser, nil, nil, "")
	return msgs, err
}

// streamGeneration calls the transport and forwards main deltas.
func (m *Manager) streamGeneration(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, emit func(ReplyEvent) error) (string, error) {
	return m.streamMember(ctx, chatID, gen, msgs, 0, emit)
}

// streamMember streams with member-aware events. Each stream owns a gate so
// withheld/retracted text is tied to this member's buffer only.
func (m *Manager) streamMember(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, member int64, emit func(ReplyEvent) error) (string, error) {
	target := regex.TargetToUserResponse
	if member > 0 {
		target = regex.TargetToPartyGeneration
	}
	gate := newStreamGate(
		replyGateSink{emit: emit, member: member, party: member > 0},
		m.streamActionTags(),
		m.regexEngine(ctx, chatID).ResponseGates(target),
	)
	var raw, thinking strings.Builder
	onDelta := func(d api.Delta) error {
		if gen.noteDelta(d) {
			return nil
		}
		if d.Reasoning != "" {
			thinking.WriteString(d.Reasoning)
			kind := ReplyEventReasoning
			if member > 0 {
				kind = ReplyEventPartyReasoning
			}
			return emit(ReplyEvent{Kind: kind, Text: d.Reasoning, Member: member})
		}
		if d.Text == "" {
			return nil
		}
		raw.WriteString(d.Text)
		return gate.Write(d.Text)
	}
	gen.reasoning = ""
	gen.beginStream()
	var final string
	var err error
	if jobFromContext(ctx) != nil {
		var targets []targetKey
		if member > 0 {
			job := jobFromContext(ctx)
			targets = []targetKey{{ChatID: job.ChatID, Member: member, Type: OpChat}}
		}
		final, err = m.jobs.call(ctx, gen, msgs, member, targets, onDelta)
	} else {
		final, err = m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	if closeErr := gate.Close(); err == nil {
		err = closeErr
	}
	gen.endStream()
	if err != nil {
		return "", err
	}
	gen.reasoning = thinking.String()
	if final == "" {
		final = raw.String()
	}
	return final, nil
}

// streamActionTags lists the registered reply-block tags the gate should hide
// while streaming (the action layer remains authoritative).
func (m *Manager) streamActionTags() []string {
	actions := m.replyActions()
	tags := make([]string, 0, len(actions))
	for _, action := range actions {
		if action.Tag != "" {
			tags = append(tags, action.Tag)
		}
	}
	return tags
}
