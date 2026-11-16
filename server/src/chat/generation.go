package chat

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
)

// generation holds the resolved per-request dependencies.
type generation struct {
	rc     api.ResolvedConnection
	secret string
	opts   api.ChatOptions
	// reasoning collects the provider "thinking" of the most recent stream
	// call on this generation; it is reset before each call.
	reasoning string
}

// prepareGeneration resolves the chat connection.
func (m *Manager) prepareGeneration(ctx context.Context, chatID int64) (*generation, error) {
	return m.prepareGenerationFor(ctx, chatID, 0)
}

// prepareGenerationFor resolves a connection id (0 = chat connection).
func (m *Manager) prepareGenerationFor(ctx context.Context, chatID, connID int64) (*generation, error) {
	if connID < 1 {
		settings, err := m.store.GetUniverseSettings(ctx, chatID)
		if err != nil {
			return nil, err
		}
		connID, _ = parseInt64(settings[SettingConnection])
	}
	if connID < 1 {
		return nil, fmt.Errorf("%w: chat has no connection configured", apperr.ErrValidation)
	}
	if m.apis == nil {
		return nil, fmt.Errorf("chat: api manager not wired")
	}
	rc, err := m.apis.ResolveConnection(ctx, connID)
	if err != nil {
		return nil, err
	}
	if rc.Type != "" && !isChatConnectionType(rc.Type) {
		return nil, fmt.Errorf("%w: connection %d is not a chat connection", apperr.ErrValidation, connID)
	}
	var secret string
	if rc.SecretName != "" {
		if m.secrets == nil {
			return nil, fmt.Errorf("chat: secret store not wired")
		}
		secret, err = m.secrets.Get(ctx, rc.SecretName)
		if err != nil {
			return nil, err
		}
	}
	return &generation{rc: rc, secret: secret, opts: chatOptionsFrom(rc.Params)}, nil
}

// buildMessagesForGeneration builds the normal universe reply payload
// (user response kind). Deferred party turns are already committed to
// history by AppendTurn and get a transient notice instead.
func (m *Manager) buildMessagesForGeneration(ctx context.Context, chatID int64) ([]api.Message, error) {
	return m.universeResponseMessages(ctx, chatID, universeResponseUser, nil, nil, "")
}

// streamGeneration calls the transport and forwards main deltas.
func (m *Manager) streamGeneration(ctx context.Context, gen *generation, msgs []api.Message, emit func(ReplyEvent) error) (string, error) {
	return m.streamMember(ctx, gen, msgs, 0, emit)
}

// streamMember streams with member-aware events.
func (m *Manager) streamMember(ctx context.Context, gen *generation, msgs []api.Message, member int64, emit func(ReplyEvent) error) (string, error) {
	var raw, thinking strings.Builder
	onDelta := func(d api.Delta) error {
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
		kind := ReplyEventDelta
		if member > 0 {
			kind = ReplyEventPartyDelta
		}
		return emit(ReplyEvent{Kind: kind, Text: d.Text, Member: member})
	}
	gen.reasoning = ""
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
	if err != nil {
		return "", err
	}
	gen.reasoning = thinking.String()
	if final == "" {
		final = raw.String()
	}
	return final, nil
}
