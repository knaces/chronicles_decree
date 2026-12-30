package api

import (
	"encoding/json"
	"net/netip"
	"net/url"
	"strings"
)

// contextPath asks a program on this computer or the home network for LM
// Studio's own model list, which says what size each model is loaded with; its
// OpenAI-shaped list does not. A program without the address answers with an
// error, and the size stays the user's to set. Services elsewhere are not asked.
func (p *openAIProtocol) contextPath(base string) string {
	if p.kind.name != ProtocolOpenAI {
		return ""
	}
	u, err := url.Parse(base)
	if err != nil || !isHomeHost(u.Hostname()) {
		return ""
	}
	u.Path = strings.TrimSuffix(strings.TrimRight(u.Path, "/"), "/v1") + "/api/v0/models"
	u.RawPath, u.RawQuery = "", ""
	return u.String()
}

func isHomeHost(host string) bool {
	if strings.EqualFold(host, "localhost") || strings.HasSuffix(strings.ToLower(host), ".localhost") {
		return true
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	return addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast()
}

// applyContext sets the loaded size of the models that are loaded. One that is
// not loaded has no size yet: LM Studio decides it when it loads the model.
func (p *openAIProtocol) applyContext(body []byte, models []Model) {
	var list struct {
		Data []struct {
			ID     string `json:"id"`
			Loaded int64  `json:"loaded_context_length"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &list) != nil {
		return
	}
	for _, row := range list.Data {
		for i := range models {
			if models[i].ID == row.ID && row.Loaded > 0 {
				models[i].ContextWindow = row.Loaded
			}
		}
	}
}
