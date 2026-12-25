package httpapi

import "net/http"

// RegisterGuidedRoutes registers the guided catalog, synchronous preview, and
// page reading routes. POST /guided/actions is registered by RegisterActionRoutes and
// validated at generation admission through the space-composed ValidateAction
// hook (guided manager preflight).
func RegisterGuidedRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, GuidedCatalogResponse](reg, http.MethodGet, "/guided",
		"Get effective guided kinds and template/schema catalog (read-only)", AccessSession, h.getGuidedCatalog)

	Register[GuidedPreviewRequest, GuidedPreviewResponse](reg, http.MethodPost, "/guided/preview",
		"Render and fit-check a guided prompt synchronously (no provider call)", AccessSession, h.guidedPreview)

	Register[GuidedPageRequest, GuidedPageResponse](reg, http.MethodPost, "/guided/page",
		"Read one public web page as plain text for a guided request (stores nothing)", AccessSession, h.guidedPage)
}
