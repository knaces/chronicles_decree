package space

import (
	"context"

	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/vectors"
)

// Matching lore by meaning needs a model. The administrator allows it at all
// (app vectors.allowed) and names the companion's model; a profile says where
// its vectors come from.

const (
	vectorsAllowed        = "vectors.allowed"
	vectorsModel          = "vectors.model"
	vectorsSource         = "vectors.source"
	vectorsConnectionID   = "vectors.connection_id"
	vectorsMinSimilarity  = "vectors.min_similarity"
	vectorsFromConnection = "connection"
)

// connectionEmbedder embeds on one of the profile's embedding connections.
type connectionEmbedder struct {
	provider  *provider.Manager
	id, model string
	threshold float64
}

func (c connectionEmbedder) Key() string        { return "connection/" + c.id + "/" + c.model }
func (c connectionEmbedder) Threshold() float64 { return c.threshold }

func (c connectionEmbedder) Embed(ctx context.Context, texts []string, _ bool) ([][]float32, error) {
	return c.provider.Embed(ctx, c.id, texts)
}

// VectorStatus says whether lore is matched by meaning, and if not what is
// missing.
type VectorStatus struct {
	Allowed bool   `json:"allowed"`
	Source  string `json:"source"` // companion or connection
	Ready   bool   `json:"ready"`
	Reason  string `json:"reason,omitempty"`
}

// embedder is the model the profile's lore is embedded with, or why there is
// none.
func (m *Manager) embedder(ctx context.Context, profile *config.ProfileConfig, prov *provider.Manager) (vectors.Embedder, VectorStatus) {
	status := VectorStatus{Source: "companion"}
	if m.opts.Vectors == nil || m.opts.AppValues == nil {
		return nil, status
	}
	app, err := m.opts.AppValues(ctx)
	if err != nil {
		status.Reason = err.Error()
		return nil, status
	}
	allowed, _ := config.GetPath(app, vectorsAllowed)
	if status.Allowed = allowed == true; !status.Allowed {
		status.Reason = "The administrator has not allowed matching by meaning."
		return nil, status
	}
	values, err := effectiveProfileValues(ctx, profile, m.defs)
	if err != nil {
		status.Reason = err.Error()
		return nil, status
	}
	if imageProfileString(values, vectorsSource) == vectorsFromConnection {
		status.Source = vectorsFromConnection
		id := imageProfileString(values, vectorsConnectionID)
		if id == "" {
			status.Reason = "Choose an embedding connection."
			return nil, status
		}
		conn, err := prov.GetConnection(ctx, id)
		if err != nil || conn.Type != "embedding" {
			status.Reason = "The chosen connection is gone or is not an embedding connection."
			return nil, status
		}
		threshold := 0.4
		if raw, ok := config.GetPath(values, vectorsMinSimilarity); ok {
			if v, ok := raw.(float64); ok {
				threshold = v
			}
		}
		return connectionEmbedder{provider: prov, id: id, model: conn.Model, threshold: threshold}, status
	}
	if m.opts.Companion == nil {
		status.Reason = "The companion is not configured."
		return nil, status
	}
	model, _ := config.GetPath(app, vectorsModel)
	name, _ := model.(string)
	return m.opts.Companion(name), status
}

// meaningFunc is the scroll engine's way to the profile's model.
func (m *Manager) meaningFunc(profile *config.ProfileConfig, prov *provider.Manager) func(context.Context, []string, []string) lore.Meaning {
	return func(ctx context.Context, queries, passages []string) lore.Meaning {
		e, _ := m.embedder(ctx, profile, prov)
		if e == nil {
			return nil
		}
		if prepared := m.opts.Vectors.Prepare(ctx, e, queries, passages); prepared != nil {
			return prepared
		}
		return nil
	}
}

// Vectors reports whether this profile's lore can be matched by meaning now. It
// asks the model for one word, so a missing one is named.
func (s *Space) Vectors(ctx context.Context) VectorStatus {
	e, status := s.vectorModel(ctx)
	if e == nil {
		return status
	}
	if _, err := e.Embed(ctx, []string{"ready"}, true); err != nil {
		status.Reason = err.Error()
		return status
	}
	status.Ready = true
	return status
}
