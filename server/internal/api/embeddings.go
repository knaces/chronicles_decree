package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"chronicles-decree/server/internal/apperr"
)

// EmbeddingProtocol turns texts into vectors. The request is the OpenAI one,
// which local servers answer too.
type EmbeddingProtocol interface {
	EmbeddingsPath() string
}

// SupportsEmbeddings reports whether p implements the embedding capability.
func SupportsEmbeddings(p Protocol) bool {
	e, ok := p.(EmbeddingProtocol)
	return ok && e.EmbeddingsPath() != ""
}

// EmbeddingsPath returns the OpenAI-style embeddings endpoint path.
func (p *openAIProtocol) EmbeddingsPath() string { return p.kind.embeddingsPath }

const maxEmbeddingBytes = 16 << 20

// Embed asks for one vector per input, in the order of the inputs, and returns
// the tokens the provider counted (0 when it says nothing).
func (c *Client) Embed(ctx context.Context, protocol Protocol, ep Endpoint, auth Auth, headers map[string]string, model string, inputs []string, extra map[string]any) (vectors [][]float32, tokens int, err error) {
	embedding, ok := protocol.(EmbeddingProtocol)
	if !ok || embedding.EmbeddingsPath() == "" {
		return nil, 0, apperr.NotConfigured("this API's protocol does not support embeddings")
	}
	body := map[string]any{}
	for key, value := range extra {
		body[key] = value
	}
	body["model"], body["input"] = model, inputs
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, 0, fmt.Errorf("api: encode request: %w", err)
	}
	reqCtx, cancel := c.requestContext(ctx)
	defer cancel()
	res, err := c.do(reqCtx, protocol, ep, auth, headers, http.MethodPost, embedding.EmbeddingsPath(), payload, "application/json")
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = res.Body.Close() }()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxEmbeddingBytes))
	if err != nil {
		return nil, 0, timeoutError(reqCtx, err)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, 0, upstreamStatusErrorWithHeader(res.StatusCode, string(data), res.Header)
	}
	var out struct {
		Data []struct {
			Index     int       `json:"index"`
			Embedding []float32 `json:"embedding"`
		} `json:"data"`
		Usage struct {
			PromptTokens int `json:"prompt_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(data, &out); err != nil || len(out.Data) != len(inputs) {
		return nil, 0, &UpstreamError{Message: "provider answered an embedding request without one vector per text", Type: "parse"}
	}
	vectors = make([][]float32, len(inputs))
	for _, item := range out.Data {
		if len(item.Embedding) == 0 {
			return nil, 0, &UpstreamError{Message: "provider returned an empty vector", Type: "parse"}
		}
		if item.Index < 0 || item.Index >= len(vectors) || vectors[item.Index] != nil {
			return nil, 0, &UpstreamError{Message: "provider answered an embedding request without saying which text each vector is for", Type: "parse"}
		}
		vectors[item.Index] = item.Embedding
	}
	return vectors, out.Usage.PromptTokens, nil
}
