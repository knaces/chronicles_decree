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
	"chronicles-decree/server/src/scroll"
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
	// within one generation, so the row written immediately after a call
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
	return false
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
// (user response kind). main is the request's newest message: the new prompt
// text (no row yet) or a referenced committed row. Deferred party turns are
// committed history and get a transient notice instead. The returned profile is
// the scene entry the main reply stores its id on.
func (m *Manager) buildMessagesForGeneration(ctx context.Context, chatID int64, main scroll.Main) (profilePrompt, error) {
	return m.universeResponseMessages(ctx, chatID, universeResponseUser, nil, nil, main, "")
}

// streamSpec carries the per-surface choices for one stream call. The helper
// owns transport/job dispatch, begin/end, gate close, reasoning capture, and
// the empty-final raw fallback; callers own their start/done/error events.
type streamSpec struct {
	// Member is the event target (0 = main/grouped, negative = universe).
	Member int64
	// Party selects party reasoning/delta event kinds.
	Party bool
	// GateTarget applies response gates for that regex target; empty forwards
	// deltas directly.
	GateTarget string
	// ExtraTags adds literal reply-block tags to the gate for this call
	// ("turn" hides the grouped-party wrapper while keeping its body).
	ExtraTags []string
	// TargetMembers lists the party members whose queued jobs this call
	// reserves; empty for main/universe calls.
	TargetMembers []int64
	// Slot names the current-turn slot for chat sync events.
	Slot string
}

// streamOnce runs one streamed generation. Each stream owns a gate so
// withheld/retracted text is tied to this buffer only.
func (m *Manager) streamOnce(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, spec streamSpec, emit func(ReplyEvent) error) (string, error) {
	var gate *streamGate
	if spec.GateTarget != "" || len(spec.ExtraTags) > 0 {
		tags := append(m.streamActionTags(), spec.ExtraTags...)
		gate = newStreamGate(
			replyGateSink{emit: emit, member: spec.Member, party: spec.Party, slot: spec.Slot},
			tags,
			m.regexEngine(ctx, chatID).ResponseGates(spec.GateTarget),
		)
	}
	var raw, thinking strings.Builder
	onDelta := func(d api.Delta) error {
		if gen.noteDelta(d) {
			return nil
		}
		if d.Reasoning != "" {
			thinking.WriteString(d.Reasoning)
			kind := ReplyEventReasoning
			if spec.Party {
				kind = ReplyEventPartyReasoning
			}
			return emit(ReplyEvent{Kind: kind, Text: d.Reasoning, Member: spec.Member, Slot: spec.Slot})
		}
		if d.Text == "" {
			return nil
		}
		raw.WriteString(d.Text)
		if gate != nil {
			return gate.Write(d.Text)
		}
		return emit(ReplyEvent{Kind: ReplyEventPartyDelta, Member: spec.Member, Text: d.Text, Slot: spec.Slot})
	}
	gen.reasoning = ""
	gen.beginStream()
	var final string
	var err error
	if job := jobFromContext(ctx); job != nil {
		targets := make([]targetKey, 0, len(spec.TargetMembers))
		for _, member := range spec.TargetMembers {
			targets = append(targets, targetKey{ChatID: job.ChatID, Member: member, Type: OpChat})
		}
		final, err = m.jobs.call(ctx, gen, msgs, spec.Member, targets, onDelta)
	} else {
		final, err = m.transport.Stream(ctx, gen.rc, gen.secret, msgs, gen.opts, onDelta)
	}
	if gate != nil {
		if closeErr := gate.Close(); err == nil {
			err = closeErr
		}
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

// streamGeneration calls the transport and forwards main deltas.
func (m *Manager) streamGeneration(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, emit func(ReplyEvent) error) (string, error) {
	return m.streamOnce(ctx, chatID, gen, msgs, streamSpec{GateTarget: regex.TargetToUserResponse, Slot: "main"}, emit)
}

// streamMember streams with member-aware events.
func (m *Manager) streamMember(ctx context.Context, chatID int64, gen *generation, msgs []api.Message, member int64, emit func(ReplyEvent) error) (string, error) {
	spec := streamSpec{GateTarget: regex.TargetToUserResponse, Slot: "main"}
	if member > 0 {
		spec = streamSpec{
			Member: member, Party: true,
			GateTarget:    regex.TargetToPartyGeneration,
			ExtraTags:     []string{"turn"},
			TargetMembers: []int64{member},
			Slot:          fmt.Sprintf("party:%d", member),
		}
	}
	return m.streamOnce(ctx, chatID, gen, msgs, spec, emit)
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
