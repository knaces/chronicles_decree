package provider

import (
	"context"
	"encoding/json"
	"fmt"
	"unicode/utf8"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	vals "chronicles-decree/server/internal/values"
)

// EmbeddingOptions are the options of an embedding connection.
type EmbeddingOptions struct {
	// MinSimilarity is the lowest similarity that counts as being about the
	// same; models spread their scores differently.
	MinSimilarity *float64       `json:"min_similarity,omitempty"`
	ExtraParams   map[string]any `json:"extra_params,omitempty"`
}

const defaultMinSimilarity = 0.4

// MinSimilarity is the connection's own, or the default.
func MinSimilarity(conn Connection) float64 {
	if v, ok := connectionOptionsMap(conn.Options)["min_similarity"].(float64); ok {
		return v
	}
	return defaultMinSimilarity
}

// Embed turns texts into one vector each on an embedding connection.
func (m *Manager) Embed(ctx context.Context, connectionID string, texts []string) ([][]float32, error) {
	return m.embed(ctx, connectionID, texts, CallTag{Purpose: "embedding"})
}

func (m *Manager) embed(ctx context.Context, connectionID string, texts []string, tag CallTag) ([][]float32, error) {
	base, err := m.resolveConnectionRequestBase(ctx, connectionID)
	if err != nil {
		return nil, err
	}
	conn := base.connection
	if conn.Type != "embedding" {
		return nil, apperr.Validation("invalid connection type", fmt.Sprintf("connection type %q cannot embed text", conn.Type))
	}
	protocol, ok := api.DefaultRegistry().Get(base.apiRow.Protocol)
	if !ok || !api.SupportsEmbeddings(protocol) {
		return nil, apperr.NotConfigured(fmt.Sprintf("protocol %q does not support embeddings", base.apiRow.Protocol))
	}
	target, err := m.finishUpstreamTarget(ctx, base)
	if err != nil {
		return nil, err
	}
	raw, err := json.Marshal(connectionOptionsMap(conn.Options))
	if err != nil {
		return nil, apperr.Internal(err)
	}
	var opts EmbeddingOptions
	if err := json.Unmarshal(raw, &opts); err != nil {
		return nil, apperr.Internal(fmt.Errorf("provider: decode embedding options: %w", err))
	}
	errs := m.errorReporter(target.auth, target.headers)
	apiReq := &api.Request{Kind: "embedding", Model: conn.Model}
	call := m.trackCall(ctx, OpenChatRequest{Tag: tag}, target, apiReq)
	vectors, tokens, err := m.client.Embed(ctx, target.protocol, target.endpoint, target.auth, target.headers, conn.Model, texts, vals.CloneMap(opts.ExtraParams))
	if err != nil {
		err = errs.appError(ctx, err)
	}
	chars := 0
	for _, text := range texts {
		chars += utf8.RuneCountInString(text)
	}
	call.finishEmbedding(chars, tokens, err)
	return vectors, err
}
