package compressor

// Engine is one resolved compression executor offered candidates per scan
// tick in registry priority order.
type Engine struct {
	ID       string   // server | browser
	Owner    string   // lease owner id written to compression_lease.owner ("" for the browser defer marker; the claim route owns browser:<session>)
	Provider Provider // nil = defer marker (browser engine; the claim route claims the candidate)
}

// BrowserMayClaim reports whether the browser is the first usable engine in
// the registry: disabled entries are skipped, and so is a server entry whose
// sidecar is unavailable (serverReady false). Browser claims run outside the
// server scan, so they must check this before acquiring leases or they could
// bypass a higher-priority server.
func BrowserMayClaim(cfg Config, serverReady bool) bool {
	for _, entry := range cfg.Engines {
		if !entry.Enabled || (entry.ID == "server" && !serverReady) {
			continue
		}
		return entry.ID == "browser"
	}
	return false
}

// EnginesFor resolves the ordered engine set for one scan tick from the
// profile registry. The server engine runs p and is left out when p is nil
// (sidecar unavailable), so its candidates stay unleased for a later tick.
// The browser engine is included only when its entry is enabled and a browser
// session is ready (browserReady); the entry is a defer marker with no
// provider, so the scan leaves the candidate unleased for the claim route.
func EnginesFor(cfg Config, p Provider, browserReady bool) []Engine {
	engines := make([]Engine, 0, len(cfg.Engines))
	for _, entry := range cfg.Engines {
		if !entry.Enabled {
			continue
		}
		switch entry.ID {
		case "server":
			if p == nil {
				continue
			}
			engines = append(engines, Engine{ID: "server", Owner: "server", Provider: p})
		case "browser":
			if !browserReady {
				continue
			}
			engines = append(engines, Engine{ID: "browser", Owner: "", Provider: nil})
		}
	}
	return engines
}
