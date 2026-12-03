// Connection rows: one usable model configuration under an API. Provider
// endpoints and transport live on the API row (api_routes.go).
package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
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

// scrollSharesRequest is the connection editor's Simple-split read. It carries
// only draft inputs the editor already owns; compression stays profile-owned.
type scrollSharesRequest struct {
	ContextSize int    `json:"context_size"`
	Preset      string `json:"preset"`
	RampMin     int    `json:"ramp_min"`
	RampMax     int    `json:"ramp_max"`
}

type scrollSharesResponse struct {
	MCW         int     `json:"mcw"`
	Reserved    float64 `json:"reserved"`
	Verbatim    float64 `json:"verbatim"`
	Compression float64 `json:"compression"`
	Summary     float64 `json:"summary"`
	Scale       float64 `json:"scale"`
	Preset      string  `json:"preset"`
}

// connectionScrollShares returns the Simple/Traditional AT split for a draft
// context size. It is arithmetic only: no blocks, no persistence, and the
// compression profile is read from the profile config.
func (h *handlers) connectionScrollShares(w http.ResponseWriter, r *http.Request) {
	route(w, r, http.StatusOK, func(ctx context.Context, req scrollSharesRequest) (any, error) {
		if req.ContextSize <= 0 {
			return nil, fmt.Errorf("%w: context_size must be greater than 0", apperr.ErrValidation)
		}
		preset := strings.ToLower(strings.TrimSpace(req.Preset))
		if preset == "" {
			preset = "balanced"
		}
		if preset != "balanced" && preset != "traditional" {
			return nil, fmt.Errorf("%w: preset %q must be balanced or traditional", apperr.ErrValidation, req.Preset)
		}
		if req.RampMin < 0 || req.RampMax < 0 {
			return nil, fmt.Errorf("%w: ramp bounds must be >= 0", apperr.ErrValidation)
		}
		if req.RampMin > 0 && req.RampMax > 0 && req.RampMax < req.RampMin {
			return nil, fmt.Errorf("%w: ramp_max %d is below ramp_min %d", apperr.ErrValidation, req.RampMax, req.RampMin)
		}
		compression := compressor.ProfileBalanced
		if h.deps.Users != nil {
			if profile, err := h.deps.Users.Get(ctx); err == nil {
				compression = compressor.ProfileFromConfig(profile.Config)
			}
		}
		split := scroll.SimpleShares(req.ContextSize, defaults.Budget{
			Preset:      preset,
			RampMin:     req.RampMin,
			RampMax:     req.RampMax,
			Compression: compression,
		})
		return scrollSharesResponse{
			MCW:         req.ContextSize,
			Reserved:    split.Reserved,
			Verbatim:    split.Verbatim,
			Compression: split.Compression,
			Summary:     split.Summary,
			Scale:       split.Scale,
			Preset:      preset,
		}, nil
	})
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
