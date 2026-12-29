package companion

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// Embedding models the sidecar ships (companion/src/embed.ts).
const (
	EmbedSmallEnglish      = "small-english"
	EmbedSmallMultilingual = "small-multilingual"
)

const embedResponseLimit = 16 << 20

// embedThreshold is the lowest similarity that counts for each model: they
// spread their scores very differently. Measured on a small set of English
// lore and messages (2026-12-26).
var embedThreshold = map[string]float64{EmbedSmallEnglish: 0.22, EmbedSmallMultilingual: 0.80}

// errNotInstalled is an ErrUnavailable that waiting does not cure. Its text is
// shown to the user as it is.
type errNotInstalled struct{}

func (errNotInstalled) Error() string {
	return "The companion is not installed; an administrator sees how in Server > Companion."
}

func (errNotInstalled) Is(target error) bool { return target == ErrUnavailable }

// errSwitchedOff is the same for a companion the administrator does not use.
type errSwitchedOff struct{}

func (errSwitchedOff) Error() string {
	return "The companion is switched off; an administrator can change that in Server > Companion."
}

func (errSwitchedOff) Is(target error) bool { return target == ErrUnavailable }

// Embedder is one of the sidecar's embedding models.
type Embedder struct {
	manager *Manager
	model   string
}

// Embedder returns the sidecar's model of that name, the English one when the
// name is unknown.
func (m *Manager) Embedder(model string) Embedder {
	if _, ok := embedThreshold[model]; !ok {
		model = EmbedSmallEnglish
	}
	return Embedder{manager: m, model: model}
}

// Key names the model for its stored vectors.
func (e Embedder) Key() string { return "companion/" + e.model }

// Threshold is the lowest similarity that counts.
func (e Embedder) Threshold() float64 { return embedThreshold[e.model] }

// Embed asks the sidecar. It starts loading a model it has not loaded, and
// answers ErrNotReady until it has.
func (e Embedder) Embed(ctx context.Context, texts []string, query bool) ([][]float32, error) {
	if e.manager == nil {
		return nil, fmt.Errorf("%w: not configured", ErrUnavailable)
	}
	if e.manager.Status().State == StateOff {
		return nil, errSwitchedOff{}
	}
	body, err := json.Marshal(map[string]any{"model": e.model, "texts": texts, "query": query})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, e.manager.endpoint+"/embed", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		if e.manager.Status().State == StateNotSetUp {
			return nil, errNotInstalled{}
		}
		return nil, fmt.Errorf("%w: the companion does not answer", ErrUnavailable)
	}
	defer func() { _ = res.Body.Close() }()
	switch {
	case res.StatusCode == http.StatusNotFound:
		return nil, fmt.Errorf("%w: the companion that answers is older than the server; restart it", ErrUnavailable)
	case res.StatusCode == http.StatusServiceUnavailable:
		return nil, fmt.Errorf("%w: the companion is still loading the model", ErrNotReady)
	case res.StatusCode != http.StatusOK:
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, errorSnippetLimit))
		return nil, fmt.Errorf("companion: embed status %d: %s", res.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var out struct {
		Vectors [][]float32 `json:"vectors"`
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, embedResponseLimit))
	if err == nil {
		err = json.Unmarshal(data, &out)
	}
	if err != nil {
		return nil, fmt.Errorf("companion: invalid embed response: %w", err)
	}
	return out.Vectors, nil
}
