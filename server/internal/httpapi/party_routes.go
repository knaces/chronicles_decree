package httpapi

import "net/http"

// RegisterPartyRoutes registers the secondary party routes.
func RegisterPartyRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, PartyResponse](reg, http.MethodGet, "/chats/{id}/party",
		"Get the chat party roster and settings", AccessSession, h.getParty)
	Register[PartyPutRequest, PartyResponse](reg, http.MethodPut, "/chats/{id}/party",
		"Replace the chat party roster and settings with revision CAS", AccessSession, h.putParty)
	Register[PartyRenameRequest, PartyResponse](reg, http.MethodPost, "/chats/{id}/party/members/{memberID}/rename",
		"Rename a member in this chat, with a line about it in the story or everywhere", AccessSession, h.renameMember)
	Register[PartyNextRequest, PartyNextResponse](reg, http.MethodPost, "/chats/{id}/party/next",
		"Pick who writes next in a party chat, without asking them", AccessSession, h.nextSpeaker)
}
