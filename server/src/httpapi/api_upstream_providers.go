// Upstream provider discovery for the connection form's aggregate-router
// selector. The response is always editable: a provider that cannot enumerate
// returns an empty list plus a warning instead of failing the editor.
package httpapi

import (
	"context"
	"net/http"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/modelinfo"
)

func (h *handlers) listAPIUpstreamProviders(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	model := strings.TrimSpace(r.URL.Query().Get("model"))
	rc, err := h.deps.APIs.ResolveAPI(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	protocol := rc.API
	if rc.EffectiveProvider != "" {
		protocol = rc.EffectiveProvider
	}
	out := map[string]any{
		"protocol": protocol, "model": model, "providers": []api.UpstreamProvider{},
	}
	if !api.IsAggregateProvider(protocol) {
		writeJSON(w, http.StatusOK, out)
		return
	}

	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		// A missing key does not block typing a known provider slug.
		out["error"] = err.Error()
		writeJSON(w, http.StatusOK, out)
		return
	}
	fetch := func(ctx context.Context) ([]modelinfo.Provider, error) {
		list, err := h.client().ListUpstreamProviders(ctx, rc, secret, model)
		if err != nil {
			return nil, err
		}
		providers := make([]modelinfo.Provider, len(list))
		for i, provider := range list {
			providers[i] = modelinfo.Provider{
				ID: provider.ID, Name: provider.Name, Available: provider.Available,
			}
		}
		return providers, nil
	}

	if h.deps.ModelInfo == nil {
		providers, err := fetch(r.Context())
		if err != nil {
			out["error"] = err.Error()
			writeJSON(w, http.StatusOK, out)
			return
		}
		out["providers"] = providers
		writeJSON(w, http.StatusOK, out)
		return
	}

	// OpenRouter lists providers per account, while NanoGPT is model-specific.
	// Endpoint and secret name keep separate gateways/accounts apart.
	cacheModel := model
	if protocol == api.ProviderOpenRouter {
		cacheModel = ""
	}
	key := strings.Join([]string{protocol, rc.Connection, rc.SecretName, cacheModel}, "\x00")
	status := h.deps.ModelInfo.LoadProviders(r.Context(), key, fetch)
	out["providers"] = status.Providers
	out["fetched_at"] = status.FetchedAt
	out["cached"] = status.Cached
	out["stale"] = status.Stale
	if status.Error != "" {
		out["error"] = status.Error
	}
	writeJSON(w, http.StatusOK, out)
}
