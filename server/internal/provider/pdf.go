package provider

import (
	"chronicles-decree/server/internal/api"
)

// optionPDFInput is the chat option with which the user overrides what the app
// knows about a model taking PDF files.
const optionPDFInput = "pdf_input"

// TakesPDF reports whether a PDF file can be sent to a chat connection. The
// user's setting goes first. OpenRouter takes a PDF for every model and reads
// it for those that cannot. An OpenAI-shaped address takes it when the model
// catalog says the model does. NanoGPT and KoboldCpp document no file input. A
// model nothing is known about does not take one.
func (m *Manager) TakesPDF(protocol, model string, options map[string]any) bool {
	if protocol == api.ProtocolKoboldCpp {
		return false
	}
	switch options[optionPDFInput] {
	case "on":
		return true
	case "off":
		return false
	}
	switch protocol {
	case api.ProtocolOpenRouter:
		return true
	case api.ProtocolOpenAI:
		if m.models == nil {
			return false
		}
		entry, _ := m.models.Lookup(protocol, model)
		takes, _ := entry.Raw["supports_pdf_input"].(bool)
		return takes
	}
	return false
}
