package provider

import (
	"chronicles-decree/server/internal/api"
)

// optionPDFInput is the chat option with which the user overrides what the app
// knows about a model taking PDF files.
const optionPDFInput = "pdf_input"

// ListedEfforts are the reasoning levels the API's own model list gives model;
// empty when it does not say.
func (m *Manager) ListedEfforts(apiID, model string) []string {
	if m.models == nil {
		return nil
	}
	return m.models.Listed(apiID, model).Efforts
}

// TakesPDF reports whether a PDF file can be sent to a chat connection. The
// user's setting goes first. OpenRouter takes a PDF for every model and reads
// it for those that cannot. Elsewhere what the provider's own model list said
// goes first (NanoGPT states it), then, for an address of the OpenAI shape and
// Anthropic, the model catalog. KoboldCpp takes none, nor does a model nothing is known about.
func (m *Manager) TakesPDF(apiID, protocol, model string, options map[string]any) bool {
	if protocol == api.ProtocolKoboldCpp {
		return false
	}
	switch options[optionPDFInput] {
	case "on":
		return true
	case "off":
		return false
	}
	if protocol == api.ProtocolOpenRouter {
		return true
	}
	if m.models == nil {
		return false
	}
	if stated := m.models.Listed(apiID, model).PDF; stated != nil {
		return *stated
	}
	if protocol == api.ProtocolOpenAI || protocol == api.ProtocolChatGPT || protocol == api.ProtocolAnthropic {
		entry, _ := m.models.Lookup(protocol, model)
		takes, _ := entry.Raw["supports_pdf_input"].(bool)
		return takes
	}
	return false
}
