package api

import (
	"encoding/json"
	"slices"
)

// chatSettings are the generation settings a connection can store, by their
// option names, in the order a form shows them.
var chatSettings = []string{
	"temperature", "top_p", "top_k", "min_p", "top_a",
	"frequency_penalty", "presence_penalty", "repetition_penalty",
	"stop", "seed", "reasoning_effort", "include_reasoning",
}

// SettingsProtocol is the optional capability of a protocol that knows by
// itself which generation settings it sends to a model.
type SettingsProtocol interface {
	ChatSettings(model string) []string
}

// ChatSettings are the generation settings p sends to model; nil when only the
// provider knows what it takes.
func ChatSettings(p Protocol, model string) []string {
	if known, ok := p.(SettingsProtocol); ok {
		return known.ChatSettings(model)
	}
	return nil
}

// OpenAISettings are those of OpenAI's own address, which refuses a request
// with a field it does not know.
func OpenAISettings() []string {
	return []string{"temperature", "top_p", "frequency_penalty", "presence_penalty", "stop", "seed", "reasoning_effort"}
}

// settings are the generation settings a model list row names; nil when it
// names none, or says that its list is not complete.
func (m providerModel) settings() []string {
	var stated struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(m.SamplingParameters, &stated) == nil && stated.Status != "" && stated.Status != "declared" {
		return nil
	}
	p := m.SupportedParameters
	var out []string
	for _, name := range chatSettings {
		// A router that lists reasoning takes the effort for it as well.
		if slices.Contains(p.names, name) || (name == "reasoning_effort" && slices.Contains(p.names, "reasoning")) {
			out = append(out, name)
		}
	}
	return out
}

// ChatSettings leaves out what Frame does not send: sampling from Claude 4.7 on.
func (anthropicProtocol) ChatSettings(model string) []string {
	out := []string{"stop", "reasoning_effort", "include_reasoning"}
	if claudeAtLeast(model, 4, 7) {
		return out
	}
	return append([]string{"temperature", "top_p", "top_k"}, out...)
}

func (chatGPTProtocol) ChatSettings(string) []string { return []string{"reasoning_effort"} }

func (*koboldProtocol) ChatSettings(string) []string {
	return []string{"temperature", "top_p", "top_k", "min_p", "top_a", "repetition_penalty", "stop", "seed"}
}

// KeepSettings takes out of typed what is a generation setting but none of the
// known ones. A stored setting outlives a change of model this way, and the
// model is never asked for what it does not take.
func KeepSettings(typed map[string]any, known []string) {
	if known == nil {
		return
	}
	for _, name := range chatSettings {
		if !slices.Contains(known, name) {
			delete(typed, name)
		}
	}
}
