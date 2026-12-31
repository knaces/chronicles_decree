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

	"chronicles-decree/server/internal/api"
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
	seed := chatID
	if seed == "" {
		seed = connectionID
	}
	return withHeader(headers, openCodeSessionHeader, sessionID(seed))
}

// chatGPTSessionHeader carries the prompt cache key of a request paid by a
// ChatGPT plan. With the key in the body alone the plan puts one of its own in
// its place, new for every request, and nothing is ever read from the cache.
const chatGPTSessionHeader = "session_id"

// chatGPTHeaders returns headers with the request's prompt cache key added for
// a ChatGPT plan. A call without a key gets none, so it never takes the place
// of the chat's cached prompt. A header the user configured wins.
func chatGPTHeaders(headers map[string]string, protocol string, req *api.Request) map[string]string {
	if protocol != api.ProtocolChatGPT {
		return headers
	}
	key, _ := req.Typed["prompt_cache_key"].(string)
	if own, set := req.Params["prompt_cache_key"]; set {
		key, _ = own.(string)
	}
	if key == "" {
		return headers
	}
	return withHeader(headers, chatGPTSessionHeader, key)
}

// withHeader returns a copy of headers with one added, unless it is there.
func withHeader(headers map[string]string, name, value string) map[string]string {
	for have := range headers {
		if strings.EqualFold(have, name) {
			return headers
		}
	}
	out := maps.Clone(headers)
	if out == nil {
		out = map[string]string{}
	}
	out[name] = value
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
