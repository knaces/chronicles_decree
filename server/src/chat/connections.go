package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
)

// connectionUse is what a generation call needs from a connection. The
// capability predicate lives here once; the resolvers below differ only in
// which predicate applies.
type connectionUse string

const (
	useChat      connectionUse = "chat"
	useImage     connectionUse = "image"
	useImageText connectionUse = "image_text"
)

// validateConnection checks existence and capability for one use. Every
// failure is ErrNotConfigured: these are settings preconditions the UI
// routes to the connection guide.
func (m *Manager) validateConnection(ctx context.Context, connID int64, use connectionUse) error {
	if m.apis == nil {
		return fmt.Errorf("chat: api manager not wired")
	}
	conn, err := m.apis.GetConnection(ctx, connID)
	if err != nil {
		return fmt.Errorf("%w: %s connection %d not found", apperr.ErrNotConfigured, use, connID)
	}
	switch use {
	case useChat:
		if !isChatConnectionType(conn.Type) {
			return fmt.Errorf("%w: connection %d is not a chat connection", apperr.ErrNotConfigured, connID)
		}
	case useImage:
		if !isImageConnectionType(conn.Type) {
			return fmt.Errorf("%w: connection %d is not an image connection", apperr.ErrNotConfigured, connID)
		}
		if conn.Type == "multimodal" && (conn.Config == nil || !conn.Config.Multimodal.Image) {
			return fmt.Errorf("%w: multimodal connection %d has no image capability", apperr.ErrNotConfigured, connID)
		}
	case useImageText:
		if !isChatConnectionType(conn.Type) && conn.Type != "image_textgen" {
			return fmt.Errorf("%w: connection %d cannot generate text", apperr.ErrNotConfigured, connID)
		}
	default:
		return fmt.Errorf("chat: unknown connection use %q", use)
	}
	return nil
}

// resolveConnection is the one resolver: validate for the use, resolve the
// endpoint/model inheritance, and fetch the secret. Chat/provider call sites
// pass the chat use; image call sites pass image/image-text.
func (m *Manager) resolveConnection(ctx context.Context, connID int64, use connectionUse) (*generation, error) {
	if err := m.validateConnection(ctx, connID, use); err != nil {
		return nil, err
	}
	rc, err := m.apis.ResolveConnection(ctx, connID)
	if err != nil {
		return nil, fmt.Errorf("%w: %s connection %d: %w", apperr.ErrNotConfigured, use, connID, err)
	}
	return m.generationFor(ctx, rc)
}

// generationFor fetches the secret for a resolved connection. One place owns
// the "secret store not wired" and missing-secret semantics.
func (m *Manager) generationFor(ctx context.Context, rc api.ResolvedConnection) (*generation, error) {
	var secret string
	if rc.SecretName != "" {
		if m.secrets == nil {
			return nil, fmt.Errorf("chat: secret store not wired")
		}
		fetched, err := m.secrets.Get(ctx, rc.SecretName)
		if err != nil {
			return nil, fmt.Errorf("%w: secret %q: %w", apperr.ErrNotConfigured, rc.SecretName, err)
		}
		secret = fetched
	}
	return &generation{rc: rc, secret: secret, opts: chatOptionsFrom(rc.Params)}, nil
}
