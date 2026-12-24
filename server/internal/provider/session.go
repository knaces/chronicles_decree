package provider

// session.go adds the per-conversation session header that some hosts require
// to route a conversation and reuse its prompt cache.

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
	sum := sha256.Sum256([]byte("chronicles-session:" + seed))
	out := maps.Clone(headers)
	if out == nil {
		out = map[string]string{}
	}
	out[openCodeSessionHeader] = "cd-" + hex.EncodeToString(sum[:16])
	return out
}
