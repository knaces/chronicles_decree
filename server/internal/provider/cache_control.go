package provider

import (
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/scroll"
)

// ownCacheParams are extra_params that already configure provider caching.
// Auto leaves such a request alone: mixed TTLs on one block are rejected.
var ownCacheParams = []string{"cache_control", "promptCaching", "prompt_caching"}

// cacheControlFor decides whether a request carries explicit cache
// breakpoints. Auto sends them only where the provider documents them for the
// model; on also covers other OpenAI-compatible endpoints the user knows to
// accept them, but on NanoGPT no model besides Claude. Protocols without the capability never get them.
func cacheControlFor(protocol api.Protocol, model string, options map[string]any, policy scroll.BreakpointPolicy) *api.CacheControl {
	capable, ok := protocol.(api.CacheBreakpointProtocol)
	if !ok {
		return nil
	}
	switch policy.Mode {
	case "on":
		// NanoGPT bills a marked request per token, outside the subscription,
		// and takes markers for Claude only, which no subscription covers.
		if protocol.Name() == api.ProtocolNanoGPT && !capable.DocumentsCacheBreakpoints(model) {
			return nil
		}
	case "auto":
		if !capable.DocumentsCacheBreakpoints(model) {
			return nil
		}
		extra, _ := options["extra_params"].(map[string]any)
		for _, key := range ownCacheParams {
			if _, set := extra[key]; set {
				return nil
			}
		}
	default:
		return nil
	}
	return &api.CacheControl{TTL: policy.TTL}
}

// CacheBreakpointTTL reports the breakpoint TTL a chat call on the connection
// sends under policy, or "" when it sends none. It applies the same decision
// as OpenChat, so cache policy always matches the requests.
func CacheBreakpointTTL(snap ConnectionSnapshot, policy scroll.BreakpointPolicy) string {
	protocol, ok := api.DefaultRegistry().Get(strings.ToLower(strings.TrimSpace(snap.Protocol)))
	if !ok {
		return ""
	}
	control := cacheControlFor(protocol, snap.Model, snap.Options, policy)
	if control == nil {
		return ""
	}
	return control.TTL
}
