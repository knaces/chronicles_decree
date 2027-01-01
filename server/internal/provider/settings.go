package provider

import (
	"net/url"
	"slices"
	"strings"

	"chronicles-decree/server/internal/api"
)

// ModelSettings are the generation settings a model of an API takes: what the
// protocol or a known address says goes first, then the API's own model list.
// nil is not known.
func (m *Manager) ModelSettings(apiRow API, model string) []string {
	if known := m.knownSettings(apiRow.Protocol, apiRow.BaseURL, model); known != nil {
		return known
	}
	if m.models == nil {
		return nil
	}
	return m.models.Listed(apiRow.ID, model).Settings
}

// sentSettings are the settings a request may hold. Model lists often leave out
// that a model can show its reasoning, so a choice the user made is sent anyway,
// except where the protocol or a known address rules it out. nil is all.
func (m *Manager) sentSettings(apiRow API, model string) []string {
	if known := m.knownSettings(apiRow.Protocol, apiRow.BaseURL, model); known != nil {
		return known
	}
	listed := m.ModelSettings(apiRow, model)
	if listed == nil {
		return nil
	}
	return append(slices.Clone(listed), "include_reasoning")
}

// ProtocolSettings are those the protocol sends to a model by its name alone.
func (m *Manager) ProtocolSettings(protocol, model string) []string {
	p, ok := m.reg.Get(protocol)
	if !ok {
		return nil
	}
	return api.ChatSettings(p, model)
}

func (m *Manager) knownSettings(protocol, baseURL, model string) []string {
	if known := m.ProtocolSettings(protocol, model); known != nil {
		return known
	}
	if isOpenAI(baseURL) {
		return api.OpenAISettings()
	}
	return nil
}

func isOpenAI(baseURL string) bool {
	u, err := url.Parse(baseURL)
	return err == nil && strings.EqualFold(u.Hostname(), "api.openai.com")
}

// nameCompletionLimit renames the reply limit for OpenAI itself, whose reasoning
// models refuse max_tokens. Other services may know only the old name.
func nameCompletionLimit(fields map[string]any) {
	if limit, ok := fields["max_tokens"]; ok {
		delete(fields, "max_tokens")
		fields["max_completion_tokens"] = limit
	}
}
