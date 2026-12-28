package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/companion"
	"chronicles-decree/server/internal/syscontrol"
)

// RegisterAdminOpsRoutes registers the admin status, runtime control,
// companion control, session kick-all, signing-key rotation, and audit routes.
func RegisterAdminOpsRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, syscontrol.Status](reg, http.MethodGet, "/admin/status",
		"Runtime status snapshot (restart reasons, companion, compression, pending restore)", AccessAdmin, h.adminStatus)

	Register[NoRequest, ServerSetup](reg, http.MethodGet, "/admin/server-setup",
		"What the first setup asks about the server, with the values now", AccessAdmin, h.adminServerSetup)

	Register[Empty, AdminOpsAcceptedResponse](reg, http.MethodPost, "/admin/restart",
		"Request a clean soft restart", AccessAdmin, h.adminRestart)

	Register[Empty, AdminOpsAcceptedResponse](reg, http.MethodPost, "/admin/relisten",
		"Listen on the configured address now, without a restart (409 when it is taken)", AccessAdmin, h.adminRelisten)

	Register[Empty, CompanionActionResponse](reg, http.MethodPost, "/admin/companion/{action}",
		"Control the managed companion sidecar (start|stop|restart)", AccessAdmin, h.adminCompanionAction)

	Register[Empty, KickAllSessionsResponse](reg, http.MethodPost, "/admin/sessions/kick-all",
		"Revoke every active session family across accounts", AccessAdmin, h.adminKickAllSessions)

	Register[Empty, RotateSigningKeyResponse](reg, http.MethodPost, "/admin/keys/rotate",
		"Retire the active signing key and activate a new one", AccessAdmin, h.adminRotateSigningKey)

	Register[NoRequest, AdminAuditResponse](reg, http.MethodGet, "/admin/audit",
		"List audit events (newest first; ?account_id=&limit=)", AccessAdmin, h.adminAudit)
}

func (h *handlers) adminStatus(c *Call, _ NoRequest) (syscontrol.Status, error) {
	if h.deps.SysControl == nil {
		return syscontrol.Status{}, apperr.Internal(errors.New("httpapi: syscontrol manager is not configured"))
	}
	return h.deps.SysControl.Status(c.Context), nil
}

func (h *handlers) adminRestart(c *Call, _ Empty) (AdminOpsAcceptedResponse, error) {
	if h.deps.SysControl == nil {
		return AdminOpsAcceptedResponse{}, apperr.Internal(errors.New("httpapi: syscontrol manager is not configured"))
	}
	h.deps.SysControl.RequestRestart()
	h.recordAdminAudit(c, auth.AuditEventRestartRequested, map[string]any{"reason": "admin_restart"})
	return AdminOpsAcceptedResponse{Accepted: true}, nil
}

func (h *handlers) adminRelisten(c *Call, _ Empty) (AdminOpsAcceptedResponse, error) {
	if h.deps.SysControl == nil {
		return AdminOpsAcceptedResponse{}, apperr.Internal(errors.New("httpapi: syscontrol manager is not configured"))
	}
	if err := h.deps.SysControl.Relisten(c.Context); err != nil {
		return AdminOpsAcceptedResponse{}, apperr.Conflict("the server keeps its address: "+err.Error(), nil)
	}
	h.recordAdminAudit(c, auth.AuditEventRelistenRequested, map[string]any{"reason": "admin_relisten"})
	return AdminOpsAcceptedResponse{Accepted: true}, nil
}

func (h *handlers) adminCompanionAction(c *Call, _ Empty) (CompanionActionResponse, error) {
	action := c.Params["action"]
	if action != "start" && action != "stop" && action != "restart" {
		return CompanionActionResponse{}, apperr.Validation("invalid companion action", "action must be start|stop|restart")
	}
	if h.deps.Companion == nil {
		return CompanionActionResponse{}, apperr.Internal(errors.New("httpapi: companion manager is not configured"))
	}
	var (
		st  companion.Status
		err error
	)
	switch action {
	case "start":
		st, err = h.deps.Companion.StartManaged(c.Context)
	case "stop":
		st, err = h.deps.Companion.StopManaged(c.Context)
	case "restart":
		st, err = h.deps.Companion.RestartManaged(c.Context)
	}
	if err != nil {
		return CompanionActionResponse{}, err
	}
	h.recordAdminAudit(c, auth.AuditEventCompanionControlled, map[string]any{
		"action":  action,
		"state":   string(st.State),
		"managed": st.Managed,
		"running": st.Running,
	})
	return CompanionActionResponse{Status: st}, nil
}

func (h *handlers) adminKickAllSessions(c *Call, _ Empty) (KickAllSessionsResponse, error) {
	if h.deps.Auth == nil {
		return KickAllSessionsResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	revoked, err := h.deps.Auth.RevokeAllSessions(c.Context)
	if err != nil {
		return KickAllSessionsResponse{}, err
	}
	c.endRevokedStreams()
	return KickAllSessionsResponse{Revoked: revoked}, nil
}

func (h *handlers) adminRotateSigningKey(c *Call, _ Empty) (RotateSigningKeyResponse, error) {
	if h.deps.Auth == nil {
		return RotateSigningKeyResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	info, err := h.deps.Auth.RotateSigningKey(c.Context)
	if err != nil {
		return RotateSigningKeyResponse{}, err
	}
	c.endRevokedStreams()
	return RotateSigningKeyResponse{Key: AdminSigningKey{
		ID:        info.ID,
		CreatedAt: info.CreatedAt,
		RetiredAt: info.RetiredAt,
	}}, nil
}

func (h *handlers) adminAudit(c *Call, _ NoRequest) (AdminAuditResponse, error) {
	if h.deps.Auth == nil {
		return AdminAuditResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	query := c.Request.URL.Query()
	accountID := query.Get("account_id")
	limit := 0
	if raw := query.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 0 {
			return AdminAuditResponse{}, apperr.Validation("invalid limit", "limit must be a non-negative integer")
		}
		limit = n
	}
	events, err := h.deps.Auth.ListAudit(c.Context, accountID, limit)
	if err != nil {
		return AdminAuditResponse{}, err
	}
	out := make([]AdminAuditEvent, 0, len(events))
	for _, ev := range events {
		detail := ev.Detail
		if detail == nil {
			detail = map[string]any{}
		}
		out = append(out, AdminAuditEvent{
			ID:        ev.ID,
			AccountID: ev.AccountID,
			Event:     ev.Event,
			Detail:    detail,
			CreatedAt: ev.CreatedAt,
		})
	}
	return AdminAuditResponse{Events: out}, nil
}
