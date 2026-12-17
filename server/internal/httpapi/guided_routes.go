package httpapi

import "net/http"

// RegisterGuidedRoutes registers the guided catalog and synchronous preview
// routes. POST /guided/actions is registered by RegisterActionRoutes and
// validated at generation admission through the space-composed ValidateAction
// hook (guided manager preflight).
func RegisterGuidedRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, GuidedCatalogResponse](reg, http.MethodGet, "/guided",
		"Get effective guided kinds and template/schema catalog (read-only)", AccessSession, h.getGuidedCatalog)

	Register[GuidedPreviewRequest, GuidedPreviewResponse](reg, http.MethodPost, "/guided/preview",
		"Render and fit-check a guided prompt synchronously (no provider call)", AccessSession, h.guidedPreview)
}
