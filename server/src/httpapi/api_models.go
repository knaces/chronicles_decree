// Model catalog reads: provider or connection scoped, with the optional
// ?type= override for an unsaved connection and LiteLLM enrichment gaps.
package httpapi

import (
	"net/http"
	"strings"

	"chronicles-decree/server/src/api"
)

// wantsAllModels reports the picker's "show all" escape hatch.
func wantsAllModels(r *http.Request) bool {
	raw := strings.TrimSpace(r.URL.Query().Get("all"))
	return raw == "1" || raw == "true"
}

// modelType reads the optional ?type= override used by the connection form
// (an unsaved connection has no row to resolve).
func modelType(w http.ResponseWriter, r *http.Request) (string, bool) {
	raw := strings.TrimSpace(r.URL.Query().Get("type"))
	if raw == "" {
		return "", true
	}
	if !api.ValidConnectionType(raw) {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: "invalid connection type"})
		return "", false
	}
	return raw, true
}

// listAPIModels asks the provider for its model ids (GET <base>/models).
func (h *handlers) listAPIModels(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	connType, ok := modelType(w, r)
	if !ok {
		return
	}
	rc, err := h.deps.APIs.ResolveAPI(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	if connType != "" {
		if path := api.ModelsPath(rc.API, connType); path != "" {
			rc.ModelsPath = path
		}
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error()})
		return
	}
	models, err := h.client().ListModels(r.Context(), rc, secret)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error()})
		return
	}
	filtered := !wantsAllModels(r)
	if filtered {
		models = api.FilterModelsForType(h.enrichModels(rc, models), connType)
	} else {
		models = h.enrichModels(rc, models)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"models": models, "models_path": rc.ModelsPath, "filtered": filtered,
	})
}

// listConnectionModels resolves a connection endpoint (including a
// client-IP target) before asking for models. The saved connection type
// selects the provider catalog (NanoGPT text vs image models); an explicit
// ?type= override lets the form preview a type change before saving.
func (h *handlers) listConnectionModels(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, "id")
	if !ok {
		return
	}
	connType, ok := modelType(w, r)
	if !ok {
		return
	}
	rc, err := h.deps.APIs.ResolveConnection(r.Context(), id)
	if err != nil {
		writeError(w, err)
		return
	}
	if connType == "" {
		connType = rc.Type
	} else if path := api.ModelsPath(rc.API, connType); path != "" {
		rc.ModelsPath = path
	}
	secret, err := h.secretFor(r.Context(), rc)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, errorBody{Error: err.Error()})
		return
	}
	models, err := h.client().ListModels(r.Context(), rc, secret)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, errorBody{Error: err.Error()})
		return
	}
	filtered := !wantsAllModels(r)
	if filtered {
		models = api.FilterModelsForType(h.enrichModels(rc, models), connType)
	} else {
		models = h.enrichModels(rc, models)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"models": models, "filtered": filtered,
		"base_url": rc.Connection, "endpoint_source": rc.EndpointSource,
		"models_path": rc.ModelsPath, "effective_provider": rc.EffectiveProvider,
	})
}

// enrichModels fills optional context/price metadata from the cached
// LiteLLM catalog. Provider-supplied fields win; LiteLLM only fills gaps.
func (h *handlers) enrichModels(rc api.ResolvedConnection, models []api.Model) []api.Model {
	if h.deps.ModelInfo == nil || len(models) == 0 {
		return models
	}
	provider := rc.API
	if rc.EffectiveProvider != "" {
		provider = rc.EffectiveProvider
	}
	for i := range models {
		entry, ok := h.deps.ModelInfo.Lookup(provider, models[i].ID)
		if !ok {
			continue
		}
		if models[i].ContextWindow == 0 {
			models[i].ContextWindow = entry.ContextWindow
		}
		if models[i].MaxOutputTokens == 0 {
			models[i].MaxOutputTokens = entry.MaxOutputTokens
		}
		if models[i].InputCostPerMillion == 0 {
			models[i].InputCostPerMillion = entry.InputCostPerToken * 1_000_000
		}
		if models[i].OutputCostPerMillion == 0 {
			models[i].OutputCostPerMillion = entry.OutputCostPerToken * 1_000_000
		}
		if models[i].Mode == "" {
			models[i].Mode = entry.Mode
		}
		models[i].SupportsVision = models[i].SupportsVision || entry.SupportsVision
		models[i].SupportsReasoning = models[i].SupportsReasoning || entry.SupportsReasoning
		if models[i].MetadataSource == "" {
			models[i].MetadataSource = "litellm"
		}
	}
	return models
}
