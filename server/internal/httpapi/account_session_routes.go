package httpapi

import (
	"errors"
	"net/http"

	"chronicles-decree/server/internal/apperr"
)

// RegisterAccountSessionRoutes registers the account session routes. Wired
// once through Deps.Modules like the other domain route modules.
func RegisterAccountSessionRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, AccountSessionsResponse](reg, http.MethodGet, "/account/sessions",
		"List the current account's session families", AccessSession, h.listAccountSessions)

	Register[Empty, RevokeSessionResponse](reg, http.MethodDelete, "/account/sessions/{id}",
		"Revoke one of the current account's session families", AccessSession, h.revokeAccountSession)

	Register[Empty, RevokeOtherSessionsResponse](reg, http.MethodPost, "/account/sessions/revoke-others",
		"Revoke every other session family of the current account", AccessSession, h.revokeOtherAccountSessions)
}

func (h *handlers) listAccountSessions(c *Call, _ NoRequest) (AccountSessionsResponse, error) {
	if h.deps.Auth == nil {
		return AccountSessionsResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	sessions, err := h.deps.Auth.ListSessions(c.Context, c.Auth)
	if err != nil {
		return AccountSessionsResponse{}, err
	}
	out := make([]SessionInfo, 0, len(sessions))
	for _, s := range sessions {
		out = append(out, sessionInfoFromAuth(s))
	}
	return AccountSessionsResponse{Sessions: out, CurrentFamilyID: c.Auth.FamilyID}, nil
}

func (h *handlers) revokeAccountSession(c *Call, _ Empty) (RevokeSessionResponse, error) {
	if h.deps.Auth == nil {
		return RevokeSessionResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	familyID := c.Params["id"]
	revoked, err := h.deps.Auth.RevokeSession(c.Context, c.Auth, familyID)
	if err != nil {
		return RevokeSessionResponse{}, err
	}
	if familyID == c.Auth.FamilyID {
		c.ClearSessionCookies()
	}
	c.endRevokedStreams()
	return RevokeSessionResponse{Revoked: sessionInfoFromAuth(revoked)}, nil
}

func (h *handlers) revokeOtherAccountSessions(c *Call, _ Empty) (RevokeOtherSessionsResponse, error) {
	if h.deps.Auth == nil {
		return RevokeOtherSessionsResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	revoked, err := h.deps.Auth.RevokeOtherSessions(c.Context, c.Auth)
	if err != nil {
		return RevokeOtherSessionsResponse{}, err
	}
	c.endRevokedStreams()
	return RevokeOtherSessionsResponse{Revoked: revoked}, nil
}
