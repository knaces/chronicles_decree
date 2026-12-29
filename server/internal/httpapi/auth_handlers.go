package httpapi

import (
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
)

func (h *handlers) health(_ *Call, _ NoRequest) (HealthResponse, error) {
	return HealthResponse{Status: "ok"}, nil
}

func (h *handlers) capabilities(_ *Call, _ NoRequest) (CapabilitiesResponse, error) {
	version := h.deps.Version
	if version == "" {
		version = "dev"
	}
	return CapabilitiesResponse{
		APIVersion:   APIVersion,
		BuildVersion: version,
		Features: map[string]bool{
			"streaming": true,
			"ui_state":  true,
			"backups":   true,
			"companion": true,
		},
	}, nil
}

func (h *handlers) authStatus(c *Call, _ NoRequest) (AuthStatusResponse, error) {
	if h.deps.Auth == nil {
		return AuthStatusResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	if h.deps.Resolver == nil {
		return AuthStatusResponse{}, apperr.Internal(errors.New("httpapi: resolver is not configured"))
	}
	// Strict application config validation stays on the status read so stale
	// stored system keys surface as explicit validation errors.
	if _, err := h.deps.Resolver.Application(c.Context); err != nil {
		return AuthStatusResponse{}, err
	}
	summary, err := h.deps.Auth.Summary(c.Context)
	if err != nil {
		return AuthStatusResponse{}, err
	}
	resp := AuthStatusResponse{
		Mode:              summary.Mode,
		HasAccounts:       summary.HasAccounts,
		UserCount:         summary.UserCount,
		LoginRequired:     summary.LoginRequired,
		AutoLogin:         summary.AutoLogin,
		SetupAllowed:      !summary.HasAccounts,
		SetupCodeRequired: !summary.HasAccounts && !c.Client.Loopback,
		Authenticated:     c.Authenticated,
		StepUpRequired:    c.StepUpRequired,
	}
	if !summary.HasAccounts {
		server, err := h.serverSetup(c)
		if err != nil {
			return AuthStatusResponse{}, err
		}
		resp.Server = &server
	}
	if c.Authenticated {
		acct := accountFromAuth(c.Auth.Account)
		resp.Account = &acct
		resp.SessionID = c.Auth.FamilyID
		if resp.RestoreID, err = h.deps.Auth.RestoreID(c.Context); err != nil {
			return AuthStatusResponse{}, err
		}
	}
	return resp, nil
}

func (h *handlers) setup(c *Call, req SetupRequest) (SessionResponse, error) {
	if h.deps.Auth == nil {
		return SessionResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	hasAccounts, err := h.deps.Auth.HasAccounts(c.Context)
	if err != nil {
		return SessionResponse{}, err
	}
	if hasAccounts {
		return SessionResponse{}, apperr.Conflict("setup has already been completed", nil)
	}
	if !c.Client.Loopback {
		if req.SetupCode == "" {
			return SessionResponse{}, apperr.Forbidden("a setup code is required from another machine or a container port; it is in the server's log")
		}
		if err := h.deps.Auth.CheckSetupCode(req.SetupCode, c.Client); err != nil {
			return SessionResponse{}, err
		}
		if req.Password == "" && !c.Client.Home {
			return SessionResponse{}, apperr.Validation("a password is required", "only a browser in the home network can use an account without one")
		}
	}
	if err := h.deps.Auth.CheckSetup(req.Username, req.Password); err != nil {
		return SessionResponse{}, err
	}
	audit, err := h.applyFirstSettings(c, req)
	if err != nil {
		return SessionResponse{}, err
	}
	sess, err := h.deps.Auth.Setup(c.Context, req.Username, req.Password, c.Client)
	if err != nil {
		return SessionResponse{}, err
	}
	if audit != nil {
		audit["actor_id"] = sess.Account.ID
		h.deps.Auth.RecordAudit(c.Context, sess.Account.ID, auth.AuditEventSystemConfigPatched, audit)
	}
	c.SetSessionCookies(sess)
	return sessionResponse(sess), nil
}

func (h *handlers) login(c *Call, req LoginRequest) (SessionResponse, error) {
	if h.deps.Auth == nil {
		return SessionResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	sess, err := h.deps.Auth.Login(c.Context, req.Username, req.Password, c.Client)
	if err != nil {
		return SessionResponse{}, err
	}
	c.SetSessionCookies(sess)
	return sessionResponse(sess), nil
}

// refresh never clears cookies when it refuses, like Server.authenticate.
func (h *handlers) refresh(c *Call, _ Empty) (SessionResponse, error) {
	if h.deps.Auth == nil {
		return SessionResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	refreshToken := cookieValue(c.Request, cookieRefresh)
	deviceID := cookieValue(c.Request, cookieDevice)
	if refreshToken == "" {
		return SessionResponse{}, apperr.Unauthorized("refresh token is required")
	}
	sess, err := h.deps.Auth.Refresh(c.Context, refreshToken, deviceID, c.Client)
	if err != nil {
		return SessionResponse{}, err
	}
	c.SetSessionCookies(sess)
	return sessionResponse(sess), nil
}

func (h *handlers) logout(c *Call, _ Empty) (Empty, error) {
	if h.deps.Auth == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	refreshToken := cookieValue(c.Request, cookieRefresh)
	err := h.deps.Auth.Logout(c.Context, refreshToken, c.Request.URL.Query().Get("reason") == "inactive")
	c.ClearSessionCookies()
	if err != nil {
		return Empty{}, err
	}
	// Pictures the browser kept. Browsers obey only on HTTPS and on this
	// machine; elsewhere a kept picture still needs a session to be shown.
	c.ResponseWriter.Header().Set("Clear-Site-Data", `"cache"`)
	c.endRevokedStreams()
	return Empty{}, nil
}

func (h *handlers) acceptInvitation(c *Call, req AcceptInvitationRequest) (SessionResponse, error) {
	if h.deps.Auth == nil {
		return SessionResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	sess, err := h.deps.Auth.AcceptInvitation(c.Context, req.Token, req.Password, c.Client)
	if err != nil {
		return SessionResponse{}, err
	}
	c.SetSessionCookies(sess)
	return sessionResponse(sess), nil
}

func (h *handlers) account(c *Call, _ NoRequest) (AccountResponse, error) {
	return AccountResponse{Account: accountFromAuth(c.Auth.Account)}, nil
}

func (h *handlers) stepUp(c *Call, req StepUpRequest) (StepUpResponse, error) {
	if h.deps.Auth == nil {
		return StepUpResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	if err := h.deps.Auth.StepUp(c.Context, c.Auth, req.Password, c.Client); err != nil {
		return StepUpResponse{}, err
	}
	return StepUpResponse{StepUp: true}, nil
}

func (h *handlers) changePassword(c *Call, req ChangePasswordRequest) (Empty, error) {
	if h.deps.Auth == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	if err := h.deps.Auth.ChangePassword(c.Context, c.Auth, req.CurrentPassword, req.NewPassword, c.Client); err != nil {
		return Empty{}, err
	}
	c.endRevokedStreams()
	c.ClearSessionCookies()
	return Empty{}, nil
}

func (h *handlers) clearPassword(c *Call, req ClearPasswordRequest) (Empty, error) {
	if h.deps.Auth == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	if err := h.deps.Auth.ClearPassword(c.Context, c.Auth, req.CurrentPassword, c.Client); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}
