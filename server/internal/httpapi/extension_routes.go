package httpapi

import "net/http"

// RegisterExtensionRoutes registers the W4 card extension store routes.
func RegisterExtensionRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, ChatExtensionsResponse](reg, http.MethodGet, "/chats/{id}/extensions",
		"List active card extension definitions and chat extension records", AccessSession, h.chatExtensions)
	Register[NoRequest, ChatExpressionsResponse](reg, http.MethodGet, "/chats/{id}/expressions",
		"List the expression pictures of the chat's speakers", AccessSession, h.chatExpressions)
}
