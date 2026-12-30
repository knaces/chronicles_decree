package api

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// koboldProtocol is KoboldCpp. Text goes to its OpenAI-compatible chat address,
// where it puts the messages into the loaded model's own chat format; its own
// generate address takes one plain string, which the model then reads as a text
// to carry on. Pictures go to its picture API beside it.
type koboldProtocol struct{ sdImages }

// koboldChat reads and frames the chat address.
var koboldChat = openAIProtocol{kind: openAIKind{name: ProtocolKoboldCpp, chatPath: "/v1/chat/completions"}}

func (p *koboldProtocol) Name() string { return ProtocolKoboldCpp }

// MaxReferences implements ReferenceProtocol: what KoboldCpp reads of
// extra_images. It does not say whether the loaded model paints from them.
func (p *koboldProtocol) MaxReferences() int { return 4 }

func (p *koboldProtocol) ChatPath(req *Request) (string, error) { return koboldChat.ChatPath(req) }

func (p *koboldProtocol) Frame(req *Request) (map[string]any, error) {
	body, err := koboldChat.Frame(req)
	if err != nil {
		return nil, err
	}
	// Without max_tokens KoboldCpp stops at its --defaultgenamt.
	if req.ReplyRoom > 0 {
		body["max_tokens"] = req.ReplyRoom
	}
	return body, nil
}

// MapTyped uses the names KoboldCpp reads where they differ from ours.
func (p *koboldProtocol) MapTyped(typed map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range typed {
		switch key {
		case "temperature", "top_p", "top_k", "min_p", "top_a", "stop":
			out[key] = value
		case "max_tokens", "max_completion_tokens":
			out["max_tokens"] = value
		case "repetition_penalty":
			out["rep_pen"] = value
		case "seed":
			out["sampler_seed"] = value
		}
	}
	return out
}

func (p *koboldProtocol) MapRouting(map[string]any, string) map[string]any { return nil }

func (p *koboldProtocol) ModelsPath() string { return "/api/v1/model" }

func (p *koboldProtocol) ParseChat(stream bool, r io.Reader, emit func(StreamEvent) error) error {
	return koboldChat.ParseChat(stream, r, emit)
}

// contextPath answers with the context size KoboldCpp was started with.
func (p *koboldProtocol) contextPath(string) string { return "/api/extra/true_max_context_length" }

func (p *koboldProtocol) applyContext(body []byte, models []Model) {
	var envelope struct {
		Value int64 `json:"value"`
	}
	if json.Unmarshal(body, &envelope) != nil || envelope.Value <= 0 {
		return
	}
	for i := range models {
		models[i].ContextWindow = envelope.Value
	}
}

func parseKoboldModel(body []byte) (string, error) {
	var envelope struct {
		Result string `json:"result"`
		Model  string `json:"model"`
	}
	if err := json.Unmarshal(body, &envelope); err != nil {
		return "", fmt.Errorf("api: decode kobold model response: %v", err)
	}
	name := strings.TrimSpace(envelope.Model)
	if name == "" {
		name = strings.TrimSpace(envelope.Result)
	}
	if name == "" {
		return "", fmt.Errorf("api: kobold returned an empty model response")
	}
	return name, nil
}

func (p *koboldProtocol) ParseModels(body []byte) ([]Model, error) {
	name, err := parseKoboldModel(body)
	if err != nil {
		return nil, err
	}
	return []Model{{ID: name, MetadataSource: "provider"}}, nil
}

func (p *koboldProtocol) UpstreamProvidersPath(string, string) (string, bool) {
	return "", false
}

func (p *koboldProtocol) ParseProviders([]byte) ([]ProviderInfo, error) {
	return []ProviderInfo{}, nil
}
