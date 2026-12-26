package httpapi

import (
	"errors"
	"net/http"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/homeaccess"
)

// HomeAccessRequest is PUT /admin/home-access. An empty token keeps the saved
// one. Replace confirms overwriting a name that already points elsewhere.
type HomeAccessRequest struct {
	Enabled      bool   `json:"enabled"`
	Provider     string `json:"provider"`
	Name         string `json:"name"`
	AddressMode  string `json:"address_mode"`
	FixedAddress string `json:"fixed_address"`
	Port         int    `json:"port"`
	Token        string `json:"token,omitempty"`
	Replace      bool   `json:"replace,omitempty"`
}

// HomeAccessTailscaleRequest is PUT /admin/home-access/tailscale.
type HomeAccessTailscaleRequest struct {
	On bool `json:"on"`
}

// RegisterHomeAccessRoutes registers HTTPS for other devices.
func RegisterHomeAccessRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	Register[NoRequest, homeaccess.Status](reg, http.MethodGet, "/admin/home-access",
		"HTTPS for other devices: settings and what is happening (never the token)", AccessAdmin, h.homeAccessGet)
	Register[HomeAccessRequest, homeaccess.Status](reg, http.MethodPut, "/admin/home-access",
		"Save and apply HTTPS for other devices (409 when the name points elsewhere, unless replace)", AccessAdmin, h.homeAccessPut)
	Register[NoRequest, homeaccess.Status](reg, http.MethodDelete, "/admin/home-access",
		"Turn HTTPS for other devices off and forget its settings and token", AccessAdmin, h.homeAccessDelete)
	Register[Empty, homeaccess.Status](reg, http.MethodPost, "/admin/home-access/check",
		"Look the name up again now", AccessAdmin, h.homeAccessCheck)
	Register[HomeAccessTailscaleRequest, homeaccess.Status](reg, http.MethodPut, "/admin/home-access/tailscale",
		"Turn Tailscale Serve for this server on or off", AccessAdmin, h.homeAccessTailscale)
}

func (h *handlers) homeAccess() (*homeaccess.Manager, error) {
	if h.deps.HomeAccess == nil {
		return nil, apperr.Internal(errors.New("httpapi: home access manager is not configured"))
	}
	return h.deps.HomeAccess, nil
}

// requirePassword refuses to open the app to other devices while nobody could
// sign in from them.
func requirePassword(c *Call) error {
	if c.Auth.Account.HasPassword {
		return nil
	}
	return apperr.Validation("set a password for your account first; other devices need it to sign in", "password")
}

func (h *handlers) homeAccessGet(c *Call, _ NoRequest) (homeaccess.Status, error) {
	m, err := h.homeAccess()
	if err != nil {
		return homeaccess.Status{}, err
	}
	return m.Status(c.Context), nil
}

func (h *handlers) homeAccessPut(c *Call, req HomeAccessRequest) (homeaccess.Status, error) {
	m, err := h.homeAccess()
	if err != nil {
		return homeaccess.Status{}, err
	}
	if req.Enabled {
		if err := requirePassword(c); err != nil {
			return homeaccess.Status{}, err
		}
	}
	err = m.Apply(c.Context, homeaccess.Change{
		Settings: homeaccess.Settings{
			Enabled: req.Enabled, Provider: req.Provider, Name: req.Name,
			AddressMode: req.AddressMode, FixedAddress: req.FixedAddress, Port: req.Port,
		},
		Token: req.Token, Replace: req.Replace,
	})
	if err != nil {
		return homeaccess.Status{}, err
	}
	h.recordAdminAudit(c, auth.AuditEventHomeAccessChanged, map[string]any{"enabled": req.Enabled, "provider": req.Provider, "address_mode": req.AddressMode})
	return m.Status(c.Context), nil
}

func (h *handlers) homeAccessDelete(c *Call, _ NoRequest) (homeaccess.Status, error) {
	m, err := h.homeAccess()
	if err != nil {
		return homeaccess.Status{}, err
	}
	if err := m.Forget(c.Context); err != nil {
		return homeaccess.Status{}, err
	}
	h.recordAdminAudit(c, auth.AuditEventHomeAccessChanged, map[string]any{"enabled": false, "forgotten": true})
	return m.Status(c.Context), nil
}

func (h *handlers) homeAccessCheck(c *Call, _ Empty) (homeaccess.Status, error) {
	m, err := h.homeAccess()
	if err != nil {
		return homeaccess.Status{}, err
	}
	m.CheckName(c.Context)
	return m.Status(c.Context), nil
}

func (h *handlers) homeAccessTailscale(c *Call, req HomeAccessTailscaleRequest) (homeaccess.Status, error) {
	m, err := h.homeAccess()
	if err != nil {
		return homeaccess.Status{}, err
	}
	if req.On {
		if err := requirePassword(c); err != nil {
			return homeaccess.Status{}, err
		}
	}
	if err := m.SetTailscale(c.Context, req.On); err != nil {
		return homeaccess.Status{}, err
	}
	h.recordAdminAudit(c, auth.AuditEventHomeAccessChanged, map[string]any{"tailscale": req.On})
	return m.Status(c.Context), nil
}
