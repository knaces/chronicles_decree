// Reply pipeline: the session manager's "Reply Message" flow (spec
// §Server Backend): append the user turn, pull the scroll payload,
// call the provider transport, stream deltas, then persist the
// assistant turn with its <preplan>-derived summary and notify scroll.
package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/regex"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/summarizer"
)

// Transport is the outbound provider call (api.Client satisfies it).
type Transport interface {
	Stream(ctx context.Context, rc api.ResolvedConnection, secret string,
		msgs []api.Message, opts api.ChatOptions, onDelta func(string) error) (string, error)
}

// SecretStore resolves a named secret (secrets.Manager satisfies it).
type SecretStore interface {
	Get(ctx context.Context, name string) (string, error)
}

// ReplyEventKind names one pipeline event.
type ReplyEventKind string

const (
	ReplyEventStart ReplyEventKind = "start"
	ReplyEventDelta ReplyEventKind = "delta"
	ReplyEventDone  ReplyEventKind = "done"
	ReplyEventError ReplyEventKind = "error"

	// Party phases (emitted after the main done event).
	ReplyEventPartyStart ReplyEventKind = "party_start"
	ReplyEventPartyDelta ReplyEventKind = "party_delta"
	ReplyEventPartyDone  ReplyEventKind = "party_done"
	ReplyEventPartyError ReplyEventKind = "party_error"
)

// SwipeInfo reports the variant position after regeneration.
type SwipeInfo struct {
	Index int `json:"index"`
	Total int `json:"total"`
}

// ReplyEvent is one streaming event from the pipeline.
type ReplyEvent struct {
	Kind   ReplyEventKind
	Text   string            // delta text / done text
	Turn   *storage.ChatTurn // done: persisted assistant turn
	Swipe  *SwipeInfo        // done: variant position
	Member int64             // party attribution (0 = main/universe)
	Err    error             // error
}

// Reply runs one full turn: commit pending swipes -> user append ->
// scroll payload -> transport stream -> summary/outbound transforms ->
// assistant append. Events are emitted synchronously; a non-nil emit
// error aborts the pipeline.
func (m *Manager) Reply(ctx context.Context, chatID int64, text string, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	// Preconditions first, so a misconfigured session does not orphan
	// a user turn.
	gen, err := m.prepareGeneration(ctx, chatID)
	if err != nil {
		return err
	}
	guard := generationKey{ChatID: chatID, Kind: "chat", ConnectionID: gen.rc.ID, Origin: "user"}
	if err := m.acquireGeneration(guard); err != nil {
		return err
	}
	defer m.releaseGeneration(guard)

	// The user turn (AppendTurn commits any pending swipe first, then
	// materializes the greeting if this is the first prompt).
	userMember := int64(0)
	if _, err := m.AppendTurn(ctx, chatID, "user", &userMember, text); err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart}); err != nil {
		return err
	}

	msgs, err := m.buildMessagesForGeneration(ctx, chatID)
	if err != nil {
		return err
	}
	final, err := m.streamGeneration(ctx, gen, msgs, emit)
	if err != nil {
		return err
	}

	// <preplan> extraction (summary) + outbound transform, on the final
	// text: per-chunk regex would break across boundaries.
	summary, stripped := summarizer.Extract(final)
	visible := m.applyOutbound(ctx, chatID, stripped)

	// Main assistant turn (the universe/main LLM reply).
	turn, err := m.AppendReplyOrigin(ctx, chatID, nil, visible, summary, "")
	if err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventDone, Turn: &turn, Text: visible}); err != nil {
		return err
	}
	// Party reactions + universe phase (non-fatal: the main reply is
	// already committed).
	if err := m.runPartyPhases(ctx, chatID, visible, emit); err != nil {
		return err
	}
	m.maybeAutoImage(ctx, chatID, turn.ID, visible)
	return nil
}

// AppendReply persists an assistant turn with its summary, touches
// activity, and notifies scroll.
func (m *Manager) AppendReply(ctx context.Context, chatID int64, member *int64, text, summary string) (storage.ChatTurn, error) {
	return m.AppendReplyOrigin(ctx, chatID, member, text, summary, "")
}

// AppendReplyOrigin is AppendReply with an origin marker.
func (m *Manager) AppendReplyOrigin(ctx context.Context, chatID int64, member *int64, text, summary, origin string) (storage.ChatTurn, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	turn, err := m.store.AppendReplyTx(ctx, chatID, member, text, summary, origin)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	m.notify(chatID, scroll.Change{OldestTouched: 0, Kind: scroll.ChangeAppended})
	return turn, nil
}

// messagesFromPayload flattens structured blocks into provider messages,
// merging consecutive same-role blocks and applying inbound regex.
// Member turns are prefixed "Name: " when the party has definitions.
func messagesFromPayload(p scroll.Payload, names map[int64]string, engine *regex.Engine, user string) []api.Message {
	var msgs []api.Message
	for _, b := range p.Blocks {
		text := macros.ExpandUser(b.Text, user)
		text = strings.TrimSpace(engine.Apply(text, regex.DirectionInbound))
		if text == "" {
			continue
		}
		if b.Member != nil && *b.Member > 0 && len(names) > 1 {
			if name := names[*b.Member]; name != "" {
				text = name + ": " + text
			}
		}
		role := b.Role
		switch role {
		case "user", "assistant", "system":
		default:
			role = "system"
		}
		if n := len(msgs); n > 0 && msgs[n-1].Role == role {
			msgs[n-1].Content += "\n\n" + text
			continue
		}
		msgs = append(msgs, api.Message{Role: role, Content: text})
	}
	return msgs
}

// chatOptionsFrom reads params["chat"] into ChatOptions. Streaming is
// the default unless the section explicitly sets "stream": false.
func chatOptionsFrom(params map[string]any) api.ChatOptions {
	opts := api.ChatOptions{Stream: true}
	raw, ok := params[api.SectionChat]
	if !ok || raw == nil {
		return opts
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return opts
	}
	if err := json.Unmarshal(b, &opts); err != nil {
		return api.ChatOptions{Stream: true}
	}
	// Explicit "stream": false in the section disables streaming.
	if sec, ok := raw.(map[string]any); ok {
		if v, ok := sec["stream"].(bool); ok {
			opts.Stream = v
		}
	}
	return opts
}

// parseInt64 parses a decimal string (settings storage).
func parseInt64(s string) (int64, error) {
	var v int64
	_, err := fmt.Sscanf(s, "%d", &v)
	return v, err
}
