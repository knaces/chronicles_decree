package httpapi

import (
	"errors"
	"slices"
	"sort"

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
	start, err := c.srv.newAccountUI(c.Context)
	if err != nil {
		return AccountResponse{}, err
	}
	mediaLimit, err := h.newProfileMediaLimit(c.Context)
	if err != nil {
		return AccountResponse{}, err
	}
	acct, err := h.deps.Auth.CreateAccount(c.Context, c.Auth, auth.CreateAccountParams{
		Username:      req.Username,
		IsAdmin:       req.IsAdmin,
		Password:      req.Password,
		Invite:        req.Invite,
		ActorPassword: req.ActorPassword,
		UI:            start,

		MediaLimitBytes: mediaLimit,
	})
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
		Username:      req.Username,
		IsAdmin:       req.IsAdmin,
		Active:        req.Active,
		Password:      req.Password,
		ClearPassword: req.ClearPassword,

		MediaLimitBytes: req.MediaLimitBytes,
	}
	if req.ClearPassword {
		if err := auth.CheckClearFrom(c.Client); err != nil {
			return AccountResponse{}, err
		}
	}
	acct, err := h.deps.Auth.UpdateAccount(c.Context, c.Auth, c.Params["id"], req.ExpectedRevision, patch)
	if err != nil {
		return AccountResponse{}, err
	}
	c.endRevokedStreams()
	if !acct.Active && h.deps.Spaces != nil {
		if err := h.deps.Spaces.StopWork(c.Context, acct.ID); err != nil {
			c.srv.logger().Warn("work of a deactivated account not stopped", "account", acct.ID, "error", err)
		}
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

	// Validate through the auth owner before touching space files so a
	// rejected delete (stale revision, last active admin) never closes or
	// destroys data.
	if err := h.deps.Auth.CheckDeleteAccount(c.Context, c.Auth, id, req.ExpectedRevision); err != nil {
		return Empty{}, err
	}
	// An open window or a running reply would keep the space in use.
	if err := h.endAccountUse(c, id); err != nil {
		return Empty{}, err
	}
	// Ordered/serialized delete: close the space, commit the auth delete, and
	// only then remove space files. A commit failure keeps files intact; a
	// space close failure refuses before the auth row is touched.
	if err := whenIdle(c, func() error {
		return h.deps.Spaces.DeleteWithCommit(c.Context, id, func() error {
			return h.deps.Auth.DeleteAccount(c.Context, c.Auth, id, req.ExpectedRevision)
		})
	}); err != nil {
		return Empty{}, err
	}
	return Empty{}, nil
}

func (h *handlers) createInvitation(c *Call, _ Empty) (InvitationResponse, error) {
	if h.deps.Auth == nil {
		return InvitationResponse{}, apperr.Internal(errors.New("httpapi: auth manager is not configured"))
	}
	inv, err := h.deps.Auth.CreateInvitation(c.Context, c.Auth, c.Params["id"])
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

	resp, detail, err := h.applySystemConfig(c, req)
	if err != nil {
		return SystemConfigPatchResponse{}, err
	}
	detail["actor_id"] = c.Auth.Account.ID
	h.deps.Auth.RecordAudit(c.Context, c.Auth.Account.ID, auth.AuditEventSystemConfigPatched, detail)
	return resp, nil
}

// applySystemConfig saves a system config patch, marks what needs a restart,
// and returns the detail for the audit entry.
func (h *handlers) applySystemConfig(c *Call, req SystemConfigPatchRequest) (SystemConfigPatchResponse, map[string]any, error) {
	expanded, err := config.ExpandPatch(req.Patch)
	if err != nil {
		return SystemConfigPatchResponse{}, nil, err
	}

	// Change accounting uses the unchecked merge so a pre-existing stale
	// stored key does not prevent an admin patch from clearing it. Strict
	// runtime reads still reject stale keys via Resolver.Application.
	before, err := h.deps.Resolver.ApplicationUnchecked(c.Context)
	if err != nil {
		return SystemConfigPatchResponse{}, nil, err
	}
	// Cross-aggregate checks (trusted proxy entries) run inside
	// SystemConfig.Patch via registered patch validators.
	snap, err := h.deps.SystemConfig.Patch(c.Context, req.ExpectedRevision, req.Patch, req.Clear)
	if err != nil {
		return SystemConfigPatchResponse{}, nil, err
	}
	after, err := h.deps.Resolver.ApplicationUnchecked(c.Context)
	if err != nil {
		return SystemConfigPatchResponse{}, nil, err
	}
	changed := config.ChangedLeafPaths(before, after)
	effects := h.deps.ConfigEffects
	if effects == nil {
		effects = config.DefaultAppConfigEffects()
	}
	report := effects.Classify(changed)
	if slices.Contains(changed, "companion.enabled") {
		// A sidecar that does not end in time is killed; the switch holds either way.
		_ = h.deps.Companion.SetUsed(c.Context, configBool(after, "companion.enabled"))
	}
	restartRequired := false
	if h.deps.SysControl != nil {
		for _, reason := range report.RestartReasons {
			if reason == "listen" {
				moved, err := h.listenMoved(c.Context, after)
				if err != nil {
					return SystemConfigPatchResponse{}, nil, err
				}
				if moved {
					h.deps.SysControl.MarkRestartRequired("listen")
					restartRequired = true
				} else {
					h.deps.SysControl.ClearRestartRequired("listen")
				}
				continue
			}
			h.deps.SysControl.MarkRestartRequired(reason)
			restartRequired = true
		}
	} else if report.RestartRequired {
		restartRequired = true
	}
	detail := map[string]any{
		"revision":         snap.Revision,
		"patch_keys":       flattenPatchPaths(expanded),
		"clear":            append([]string(nil), req.Clear...),
		"restart_required": restartRequired,
	}
	if len(changed) > 0 {
		detail["changed"] = changed
	}
	if len(report.RestartReasons) > 0 {
		detail["restart_reasons"] = report.RestartReasons
	}
	values := snap.Values
	if values == nil {
		values = map[string]any{}
	}
	return SystemConfigPatchResponse{
		Values:          values,
		Revision:        snap.Revision,
		RestartRequired: restartRequired,
	}, detail, nil
}

// flattenPatchPaths returns dotted paths of patch leaves (including nil
// deletion markers) for non-secret audit metadata.
func flattenPatchPaths(patch map[string]any) []string {
	out := []string{}
	var walk func(prefix string, m map[string]any)
	walk = func(prefix string, m map[string]any) {
		keys := make([]string, 0, len(m))
		for k := range m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			path := k
			if prefix != "" {
				path = prefix + "." + k
			}
			if child, ok := m[k].(map[string]any); ok && m[k] != nil {
				walk(path, child)
				continue
			}
			out = append(out, path)
		}
	}
	walk("", patch)
	return out
}

func (h *handlers) recordAdminAudit(c *Call, event string, detail map[string]any) {
	if h.deps.Auth == nil || c == nil {
		return
	}
	accountID := c.Auth.Account.ID
	h.deps.Auth.RecordAudit(c.Context, accountID, event, detail)
}
