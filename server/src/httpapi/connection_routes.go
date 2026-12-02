// Connection rows: one usable model configuration under an API. Provider
// endpoints and transport live on the API row (api_routes.go).
package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"strings"

	"chronicles-decree/server/src/api"
)

// --- Connections ---

func (h *handlers) listConnections(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if raw := q.Get("api_id"); raw != "" {
		apiID, ok := parseQueryID(w, raw, "api_id")
		if !ok {
			return
		}
		conns, err := h.deps.APIs.ListConnectionsForAPI(r.Context(), apiID)
		if handleErr(w, err) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
		return
	}
	conns, err := h.deps.APIs.ListConnections(r.Context(), q.Get("type"))
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"connections": conns})
}

// cacheGroupView is one base cache identity with its option variants. The
// group/variant keys are opaque hashes: the secret account stays internal while
// endpoint/provider/model remain visible (the API editor shows them already).
type cacheGroupView struct {
	Key      string             `json:"key"`
	Endpoint string             `json:"endpoint"`
	Provider string             `json:"provider"`
	Model    string             `json:"model"`
	Variants []cacheVariantView `json:"variants"`
}

type cacheVariantView struct {
	Key         string                `json:"key"`
	Label       string                `json:"label"`
	Connections []cacheConnectionView `json:"connections"`
}

type cacheConnectionView struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Type      string `json:"type"`
	Reasoning string `json:"reasoning,omitempty"`
}

// listConnectionCacheGroups derives the read-only provider cache table from the
// connection rows. It never fetches secret values: one unresolved connection
// (missing parent API, unsupported type, absent secret) is skipped so the rest
// of the list still returns 200.
func (h *handlers) listConnectionCacheGroups(w http.ResponseWriter, r *http.Request) {
	conns, err := h.deps.APIs.ListConnections(r.Context(), "")
	if handleErr(w, err) {
		return
	}
	groups := make([]cacheGroupView, 0)
	groupIndex := map[string]int{}   // CacheIdentity -> groups index
	variantIndex := map[string]int{} // CacheKey -> group variant index
	for _, c := range conns {
		if !textCacheType(c.Type) {
			continue
		}
		rc, err := h.deps.APIs.ResolveConnection(r.Context(), c.ID)
		if err != nil {
			continue
		}
		account := ""
		if rc.SecretName != "" {
			if h.deps.Secrets == nil {
				continue
			}
			account, err = h.deps.Secrets.Account(r.Context(), rc.SecretName)
			if err != nil {
				continue
			}
		}
		identity := rc.CacheIdentity(account)
		gi, ok := groupIndex[identity]
		if !ok {
			gi = len(groups)
			groupIndex[identity] = gi
			groups = append(groups, cacheGroupView{
				Key:      opaqueCacheKey("cg-", identity),
				Endpoint: rc.Connection,
				Provider: rc.API,
				Model:    rc.Model,
				Variants: make([]cacheVariantView, 0),
			})
		}
		opts := rc.ChatOptions()
		key := rc.CacheKey(account, opts)
		vi, ok := variantIndex[key]
		if !ok {
			vi = len(groups[gi].Variants)
			variantIndex[key] = vi
			groups[gi].Variants = append(groups[gi].Variants, cacheVariantView{
				Key:         opaqueCacheKey("ck-", key),
				Label:       cacheVariantLabel(rc, opts),
				Connections: make([]cacheConnectionView, 0),
			})
		}
		groups[gi].Variants[vi].Connections = append(groups[gi].Variants[vi].Connections, cacheConnectionView{
			ID:        rc.ID,
			Name:      rc.Name,
			Type:      rc.Type,
			Reasoning: strings.TrimSpace(opts.ReasoningEffort),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

// textCacheType reports whether a connection writes a text prompt prefix.
// image_textgen is a text stage; image-only rows never share a text cache.
func textCacheType(t string) bool {
	return api.IsChatConnectionType(t) || t == "image_textgen"
}

// opaqueCacheKey hashes an internal identity into the response key namespace.
func opaqueCacheKey(prefix, identity string) string {
	sum := sha256.Sum256([]byte(identity))
	return prefix + hex.EncodeToString(sum[:16])
}

// cacheVariantLabel is the short human reason shown beside a variant.
func cacheVariantLabel(rc api.ResolvedConnection, opts api.ChatOptions) string {
	parts := make([]string, 0, 3)
	switch effort := strings.TrimSpace(opts.ReasoningEffort); {
	case effort != "":
		parts = append(parts, "reasoning "+effort)
	case opts.ReasoningMinTokens > 0, opts.ReasoningMaxTokens > 0, opts.RequestReasoning:
		parts = append(parts, "reasoning")
	}
	if rc.UpstreamProvider != "" || rc.ProviderSticky {
		parts = append(parts, "router pinned")
	}
	if len(bytes.TrimSpace(opts.RequestJSON)) > 0 || len(bytes.TrimSpace(rc.ProviderConfig)) > 0 {
		parts = append(parts, "raw request override")
	}
	if len(parts) == 0 {
		return "default"
	}
	return strings.Join(parts, " + ")
}

func (h *handlers) createConnection(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusCreated, func(ctx context.Context, req api.Connection) (any, error) {
		return h.deps.APIs.CreateConnection(ctx, req)
	})
}

func (h *handlers) getConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	c, err := h.deps.APIs.GetConnection(r.Context(), id)
	if handleErr(w, err) {
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (h *handlers) patchConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	route(w, r, http.StatusOK, func(ctx context.Context, req api.Connection) (any, error) {
		return h.deps.APIs.UpdateConnection(ctx, id, req)
	})
}

func (h *handlers) deleteConnection(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	if handleErr(w, h.deps.APIs.DeleteConnection(r.Context(), id)) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
