package httpapi

import "net/http"

// RegisterActionRoutes registers the W5 owner action submission and job
// inspection/stream routes.
func RegisterActionRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	RegisterStream[ActionRequest, ActionResponse](reg, http.MethodPost, "/chats/{id}/actions",
		"Submit a chat owner action (202 JSON or SSE with Accept: text/event-stream)", AccessSession, h.submitChatAction)
	RegisterStream[ActionRequest, ActionResponse](reg, http.MethodPost, "/characters/{id}/actions",
		"Submit a character owner action (202 JSON or SSE with Accept: text/event-stream)", AccessSession, h.submitCharacterAction)
	RegisterStream[ActionRequest, ActionResponse](reg, http.MethodPost, "/universes/{id}/actions",
		"Submit a universe owner action (202 JSON or SSE with Accept: text/event-stream)", AccessSession, h.submitUniverseAction)
	RegisterStream[ActionRequest, ActionResponse](reg, http.MethodPost, "/guided/actions",
		"Submit a guided owner action (202 JSON or SSE with Accept: text/event-stream)", AccessSession, h.submitGuidedAction)
	Register[NoRequest, JobResponse](reg, http.MethodGet, "/jobs/{jobID}",
		"Get one job view", AccessSession, h.getJob)
	RegisterStream[NoRequest, JobEventResponse](reg, http.MethodGet, "/jobs/{jobID}/events",
		"Attach to or resume a job event stream (SSE, Last-Event-ID cursor)", AccessSession, h.jobEvents)
}
