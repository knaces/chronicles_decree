package provider

// session.go holds what single hosts of a shared protocol want differently: the
// per-conversation session header some need to route a conversation and reuse
// its prompt cache, and request fields one refuses.

import (
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"net/url"
	"strings"
)

// openCodeSessionHeader is mandatory on OpenCode's chat endpoints.
const openCodeSessionHeader = "x-opencode-session"

// sessionHeaders returns headers with the host's session header added. The id
// is stable per chat (per connection for calls without one) and reveals
// neither. A header the user configured wins.
func sessionHeaders(headers map[string]string, baseURL, chatID, connectionID string) map[string]string {
	u, err := url.Parse(baseURL)
	if err != nil {
		return headers
	}
	host := strings.ToLower(u.Hostname())
	if host != "opencode.ai" && !strings.HasSuffix(host, ".opencode.ai") {
		return headers
	}
	for name := range headers {
		if strings.EqualFold(name, openCodeSessionHeader) {
			return headers
		}
	}
	seed := chatID
	if seed == "" {
		seed = connectionID
	}
	out := maps.Clone(headers)
	if out == nil {
		out = map[string]string{}
	}
	out[openCodeSessionHeader] = sessionID(seed)
	return out
}

// sessionID names a conversation to a provider without revealing its id.
func sessionID(seed string) string {
	if seed == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("chronicles-session:" + seed))
	return "cd-" + hex.EncodeToString(sum[:16])
}

// refusesStreamOptions names the host whose published request schema allows no
// unknown fields and lacks stream_options (Mistral).
func refusesStreamOptions(baseURL string) bool {
	u, err := url.Parse(baseURL)
	return err == nil && strings.EqualFold(u.Hostname(), "api.mistral.ai")
}
