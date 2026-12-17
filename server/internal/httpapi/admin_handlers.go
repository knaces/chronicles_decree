package httpapi

import (
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/config"
)

func (h *handlers) listAccounts(c *Call, _ NoRequest) (AccountsResponse, error) {
	if h.deps.Auth == nil {
		return AccountsResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	accounts, err := h.deps.Auth.ListAccounts(c.Context)
	if err != nil {
		return AccountsResponse{}, err
	}
	out := make([]Account, 0, len(accounts))
	for _, a := range accounts {
		out = append(out, accountFromAuth(a))
	}
	return AccountsResponse{Accounts: out}, nil
}

func (h *handlers) createAccount(c *Call, req CreateAccountRequest) (AccountResponse, error) {
	if h.deps.Auth == nil {
		return AccountResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	acct, err := h.deps.Auth.CreateAccount(c.Context, req.Username, req.IsAdmin)
	if err != nil {
		return AccountResponse{}, err
	}
	return AccountResponse{Account: accountFromAuth(acct)}, nil
}

func (h *handlers) updateAccount(c *Call, req UpdateAccountRequest) (AccountResponse, error) {
	if h.deps.Auth == nil {
		return AccountResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	patch := auth.AccountPatch{
		Username: req.Username,
		IsAdmin:  req.IsAdmin,
		Active:   req.Active,
		Password: req.Password,
	}
	acct, err := h.deps.Auth.UpdateAccount(c.Context, c.Auth, c.Params["id"], req.ExpectedRevision, patch)
	if err != nil {
		return AccountResponse{}, err
	}
	return AccountResponse{Account: accountFromAuth(acct)}, nil
}

func (h *handlers) deleteAccount(c *Call, req DeleteAccountRequest) (Empty, error) {
	if h.deps.Auth == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	if h.deps.Spaces == nil {
		return Empty{}, apperr.Internal(errors.New("httpapi: space manager is not configured"))
	}
	id := c.Params["id"]

	// Validate through the auth owner before removing space files so a
	// rejected delete (stale revision, last active admin) never destroys data.
	if err := h.deps.Auth.CheckDeleteAccount(c.Context, c.Auth, id, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	if err := h.deps.Spaces.Delete(c.Context, id); err != nil {
		return Empty{}, err
	}
	if err := h.deps.Auth.DeleteAccount(c.Context, c.Auth, id, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) createInvitation(c *Call, _ Empty) (InvitationResponse, error) {
	if h.deps.Auth == nil {
		return InvitationResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	inv, err := h.deps.Auth.CreateInvitation(c.Context, c.Params["id"])
	if err != nil {
		return InvitationResponse{}, err
	}
	return InvitationResponse{Token: inv.Token, ExpiresAt: inv.ExpiresAt}, nil
}

func (h *handlers) getSystemConfig(c *Call, _ NoRequest) (SystemConfigResponse, error) {
	if h.deps.SystemConfig == nil {
		return SystemConfigResponse{}, apperr.Internal(errors.New("httpapi: system config manager is not configured"))
	}
	values, err := h.deps.SystemConfig.GetAll(c.Context)
	if err != nil {
		return SystemConfigResponse{}, err
	}
	rev, err := h.deps.SystemConfig.Revision(c.Context)
	if err != nil {
		return SystemConfigResponse{}, err
	}
	if values == nil {
		values = map[string]any{}
	}
	return SystemConfigResponse{Values: values, Revision: rev}, nil
}

func (h *handlers) patchSystemConfig(c *Call, req SystemConfigPatchRequest) (SystemConfigPatchResponse, error) {
	if h.deps.SystemConfig == nil {
		return SystemConfigPatchResponse{}, apperr.Internal(errors.New("httpapi: system config manager is not configured"))
	}
	if h.deps.Resolver == nil {
		return SystemConfigPatchResponse{}, apperr.Internal(errors.New("httpapi: resolver is not configured"))
	}
	if h.deps.Auth == nil {
		return SystemConfigPatchResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}

	expanded, err := config.ExpandPatch(req.Patch)
	if err != nil {
		return SystemConfigPatchResponse{}, err
	}

	before, err := h.deps.Resolver.Application(c.Context)
	if err != nil {
		return SystemConfigPatchResponse{}, err
	}
	oldMode, _ := configString(before, "auth.mode")
	oldListen, _ := configString(before, "server.listen")

	if v, ok := config.GetPath(expanded, "auth.mode"); ok {
		if mode, ok := v.(string); ok && mode == "multi" && oldMode != "multi" {
			if err := h.deps.Auth.CanSwitchToMulti(c.Context); err != nil {
				return SystemConfigPatchResponse{}, err
			}
		}
	}

	snap, err := h.deps.SystemConfig.Patch(c.Context, req.ExpectedRevision, req.Patch, req.Clear)
	if err != nil {
		return SystemConfigPatchResponse{}, err
	}
	after, err := h.deps.Resolver.Application(c.Context)
	if err != nil {
		return SystemConfigPatchResponse{}, err
	}
	newListen, _ := configString(after, "server.listen")
	if h.deps.SysControl != nil {
		runningListen := h.deps.SysControl.Status(c.Context).Listen
		if newListen != runningListen {
			h.deps.SysControl.MarkRestartRequired("listen")
		} else {
			h.deps.SysControl.ClearRestartRequired("listen")
		}
	}
	values := snap.Values
	if values == nil {
		values = map[string]any{}
	}
	return SystemConfigPatchResponse{
		Values:          values,
		Revision:        snap.Revision,
		RestartRequired: newListen != oldListen,
	}, nil
}
