// Model discovery and health probes. The wire dialect is selected by the
// connection's protocol registration (see protocol.go).
package api

import (
	"context"
	"fmt"
	"sort"
	"strings"
)

// Model is one provider-advertised model id.
type Model struct {
	ID      string `json:"id"`
	OwnedBy string `json:"owned_by,omitempty"`
	// Metadata is informational: it never changes the request by itself.
	ContextWindow        int     `json:"context_window,omitempty"`
	MaxOutputTokens      int     `json:"max_output_tokens,omitempty"`
	InputCostPerMillion  float64 `json:"input_cost_per_million,omitempty"`
	OutputCostPerMillion float64 `json:"output_cost_per_million,omitempty"`
	Mode                 string  `json:"mode,omitempty"`
	SupportsVision       bool    `json:"supports_vision,omitempty"`
	SupportsReasoning    bool    `json:"supports_reasoning,omitempty"`
	MetadataSource       string  `json:"metadata_source,omitempty"`
}

// FilterModelsForType narrows a mixed provider catalog to a connection type.
// It uses the provider/LiteLLM mode when present and falls back to the model
// id's family (InferMode) for catalogs that publish ids only (OpenAI /models
// and most OpenAI-compatible servers). A catalog with no signal at all is
// returned unchanged so a picker never empties because of naming conventions;
// when there is a signal, non-matching models are dropped (an empty result is
// honest: the server has no usable model for that type, and the picker offers
// a "show all" escape hatch).
func FilterModelsForType(models []Model, connType string) []Model {
	if connType == "" || len(models) == 0 {
		return models
	}
	signal := false
	out := make([]Model, 0, len(models))
	for _, m := range models {
		mode := effectiveModelMode(m)
		if mode == "" {
			// No capability signal: keep it for text transports (most
			// id-only catalogs are chat models) but not for image pickers,
			// which need an explicit image family.
			if connType != "image" {
				out = append(out, m)
			}
			continue
		}
		signal = true
		if modelModeMatches(mode, connType) {
			out = append(out, m)
		}
	}
	if !signal {
		return models
	}
	return out
}

// effectiveModelMode prefers the provider/LiteLLM mode and otherwise infers
// the family from the id.
func effectiveModelMode(m Model) string {
	if mode := strings.ToLower(strings.TrimSpace(m.Mode)); mode != "" {
		return mode
	}
	return InferMode(m.ID)
}

// InferMode classifies an id that carries no mode metadata. Providers that
// publish ids only still use stable family names, so the pickers can keep an
// image/audio/embedding id out of a chat connection (and the reverse). It
// returns "" when the id gives no signal.
//
// Non-chat families are checked first: "gpt-image-1", "qwen-image" and
// "gpt-4o-audio-preview" would otherwise match their chat prefixes.
func InferMode(id string) string {
	name := strings.ToLower(strings.TrimSpace(id))
	if name == "" {
		return ""
	}
	// Provider prefixes ("openai/gpt-4o", "accounts/.../models/...") do not
	// change the family.
	if slash := strings.LastIndex(name, "/"); slash >= 0 {
		name = name[slash+1:]
	}
	name = strings.TrimPrefix(name, "models/")

	switch {
	case containsAny(name, "dall-e", "dalle", "gpt-image", "image", "imagen",
		"stable-diffusion", "sdxl", "sd3", "flux", "midjourney", "ideogram",
		"recraft", "cogview", "kolors", "seedream", "wanx", "firefly",
		"dreamshaper", "realvis", "playground-v2"):
		return "image_generation"
	case containsAny(name, "embed", "bge-", "e5-", "gte-", "voyage"):
		return "embedding"
	case containsAny(name, "moderation"):
		return "moderation"
	case containsAny(name, "rerank", "cross-encoder"):
		return "rerank"
	case containsAny(name, "whisper", "tts", "transcribe", "speech", "lyria"):
		return "audio"
	case strings.HasPrefix(name, "o1"), strings.HasPrefix(name, "o3"),
		strings.HasPrefix(name, "o4"):
		return "chat"
	case containsAny(name, "gpt-", "chatgpt", "claude", "gemini", "gemma",
		"llama", "llava", "mistral", "mixtral", "pixtral", "codestral",
		"qwen", "deepseek", "command", "phi-", "phi3", "phi4", "yi-", "glm",
		"kimi", "grok", "nemotron", "falcon", "mpt-", "dbrx", "solar-",
		"hermes", "vicuna", "wizard", "dolphin", "zephyr", "granite", "olmo",
		"ernie", "jamba", "nova-", "sonar", "minicpm"):
		return "chat"
	}
	return ""
}

func containsAny(name string, markers ...string) bool {
	for _, marker := range markers {
		if strings.Contains(name, marker) {
			return true
		}
	}
	return false
}

func modelModeMatches(mode, connType string) bool {
	imageMode := mode == "image" || strings.HasPrefix(mode, "image_")
	switch connType {
	case "image":
		return imageMode
	case "chat", "multimodal", "image_textgen":
		return !imageMode &&
			mode != "embedding" && mode != "rerank" && mode != "moderation" &&
			!strings.HasPrefix(mode, "audio")
	}
	return true
}

// ListModels fetches the provider's model list. It uses the same base
// URL, headers, and auth scheme as chat requests.
func (c *Client) ListModels(ctx context.Context, rc ResolvedConnection, secret string) ([]Model, error) {
	if strings.TrimSpace(rc.Connection) == "" {
		return nil, fmt.Errorf("api: base URL is required")
	}
	return protocolFor(rc).ListModels(c, ctx, rc, secret)
}

func sortedModels(models []Model) []Model {
	out := make([]Model, 0, len(models))
	for _, m := range models {
		if strings.TrimSpace(m.ID) == "" {
			continue
		}
		out = append(out, m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// HealthResult classifies a provider probe for the UI status bar.
type HealthResult struct {
	OK        bool   `json:"ok"`
	Reachable bool   `json:"reachable"`
	Status    int    `json:"status,omitempty"`
	LatencyMS int64  `json:"latency_ms"`
	Models    int    `json:"models,omitempty"`
	Error     string `json:"error,omitempty"`
}

// CheckHealth probes the provider. Any HTTP response means the network path
// is reachable; 2xx means healthy.
func (c *Client) CheckHealth(ctx context.Context, rc ResolvedConnection, secret string) HealthResult {
	if strings.TrimSpace(rc.Connection) == "" {
		return HealthResult{Error: "base URL is required"}
	}
	return protocolFor(rc).CheckHealth(c, ctx, rc, secret)
}
