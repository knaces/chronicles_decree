package httpapi

import "net/http"

// APIVersion is the HTTP contract version advertised to UIs. It bumps only on
// a breaking contract change, never on additive ones.
const APIVersion = 1

type versionInfo struct {
	APIVersion int    `json:"apiVersion"`
	Version    string `json:"version"`
}

// uiVersion is the unauthenticated build/API handshake route; a UI that pins
// a different APIVersion must not mount.
func (h *globalHandlers) uiVersion(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, versionInfo{APIVersion: APIVersion, Version: h.deps.Version})
}
