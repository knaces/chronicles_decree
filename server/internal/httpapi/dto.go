package httpapi

import (
	"chronicles-decree/server/internal/auth"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/seed"
)

// Account is the public account view (snake_case JSON; timestamps unix ms).
type Account struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	IsAdmin     bool   `json:"is_admin"`
	Active      bool   `json:"active"`
	HasPassword bool   `json:"has_password"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
	Revision    int64  `json:"revision"`
}

func accountFromAuth(a auth.Account) Account {
	return Account{
		ID:          a.ID,
		Username:    a.Username,
		IsAdmin:     a.IsAdmin,
		Active:      a.Active,
		HasPassword: a.HasPassword,
		CreatedAt:   a.CreatedAt,
		UpdatedAt:   a.UpdatedAt,
		Revision:    a.Revision,
	}
}

// HealthResponse is GET /healthz.
type HealthResponse struct {
	Status string `json:"status"`
}

// CapabilitiesResponse is GET /capabilities.
type CapabilitiesResponse struct {
	APIVersion   string          `json:"api_version"`
	BuildVersion string          `json:"build_version"`
	Features     map[string]bool `json:"features"`
}

// AuthStatusResponse is GET /auth/status.
type AuthStatusResponse struct {
	Mode            string   `json:"mode"`
	HasAccounts     bool     `json:"has_accounts"`
	SetupAllowed    bool     `json:"setup_allowed"`
	Authenticated   bool     `json:"authenticated"`
	SingleAccountID string   `json:"single_account_id,omitempty"`
	Account         *Account `json:"account,omitempty"`
}

// SetupRequest is POST /auth/setup. Password is required in multi mode and
// optional in single mode (passwordless single admin).
type SetupRequest struct {
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
}

// LoginRequest is POST /auth/login.
type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// AcceptInvitationRequest is POST /invitations/accept.
type AcceptInvitationRequest struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

// SessionResponse is returned by setup/login/refresh/invitation acceptance.
// Expiry timestamps are unix milliseconds.
type SessionResponse struct {
	Account          Account `json:"account"`
	AccessExpiresAt  int64   `json:"access_expires_at"`
	RefreshExpiresAt int64   `json:"refresh_expires_at"`
}

func sessionResponse(s auth.Session) SessionResponse {
	return SessionResponse{
		Account:          accountFromAuth(s.Account),
		AccessExpiresAt:  s.AccessExpiresAt.UnixMilli(),
		RefreshExpiresAt: s.RefreshExpiresAt.UnixMilli(),
	}
}

// AccountResponse is GET /account.
type AccountResponse struct {
	Account Account `json:"account"`
}

// StepUpRequest is POST /auth/step-up.
type StepUpRequest struct {
	Password string `json:"password"`
}

// StepUpResponse is the step-up success response.
type StepUpResponse struct {
	StepUp bool `json:"step_up"`
}

// ChangePasswordRequest is POST /account/password.
type ChangePasswordRequest struct {
	CurrentPassword string `json:"current_password"`
	NewPassword     string `json:"new_password"`
}

// AccountsResponse is GET /admin/accounts.
type AccountsResponse struct {
	Accounts []Account `json:"accounts"`
}

// CreateAccountRequest is POST /admin/accounts.
type CreateAccountRequest struct {
	Username string `json:"username"`
	IsAdmin  bool   `json:"is_admin"`
}

// UpdateAccountRequest is PATCH /admin/accounts/{id}. Nil fields are unchanged.
type UpdateAccountRequest struct {
	ExpectedRevision int64   `json:"expected_revision"`
	Username         *string `json:"username,omitempty"`
	IsAdmin          *bool   `json:"is_admin,omitempty"`
	Active           *bool   `json:"active,omitempty"`
	Password         *string `json:"password,omitempty"`
}

// DeleteAccountRequest is DELETE /admin/accounts/{id}.
type DeleteAccountRequest struct {
	ExpectedRevision int64 `json:"expected_revision"`
}

// InvitationResponse is POST /admin/accounts/{id}/invitations.
type InvitationResponse struct {
	Token     string `json:"token"`
	ExpiresAt int64  `json:"expires_at"`
}

// SystemConfigResponse is GET /admin/system-config.
type SystemConfigResponse struct {
	Values   map[string]any `json:"values"`
	Revision int64          `json:"revision"`
}

// SystemConfigPatchRequest is PATCH /admin/system-config. SingleAccountID is
// required when the patch switches auth.mode from multi to single and names
// the active-admin account admitted in single mode.
type SystemConfigPatchRequest struct {
	ExpectedRevision int64          `json:"expected_revision"`
	Patch            map[string]any `json:"patch,omitempty"`
	Clear            []string       `json:"clear,omitempty"`
	SingleAccountID  string         `json:"single_account_id,omitempty"`
}

// SystemConfigPatchResponse is the PATCH /admin/system-config response.
type SystemConfigPatchResponse struct {
	Values          map[string]any `json:"values"`
	Revision        int64          `json:"revision"`
	RestartRequired bool           `json:"restart_required"`
}

// ProfileEffectiveResponse is GET /profile/effective.
type ProfileEffectiveResponse struct {
	Values map[string]any `json:"values"`
}

// ProfileConfigResponse is GET /profile/config and PATCH /profile/config.
type ProfileConfigResponse struct {
	Values   map[string]any `json:"values"`
	Revision int64          `json:"revision"`
}

// ProfileConfigPatchRequest is PATCH /profile/config.
type ProfileConfigPatchRequest struct {
	ExpectedRevision int64          `json:"expected_revision"`
	Patch            map[string]any `json:"patch,omitempty"`
	Clear            []string       `json:"clear,omitempty"`
}

// DefaultsDefine is the define metadata listed by GET /defaults.
type DefaultsDefine struct {
	Path   string `json:"path"`
	Format string `json:"format"`
}

// DefaultsResponse is GET /defaults: shipped view + provenance, never profile
// overrides.
type DefaultsResponse struct {
	Configs     []defaults.Catalog `json:"configs"`
	Defines     []DefaultsDefine   `json:"defines"`
	CatalogHash string             `json:"catalog_hash"`
	Skipped     bool               `json:"skipped"`
	Provenance  []seed.Provenance  `json:"provenance"`
}

// SeedsApplyResponse is POST /profile/seeds/apply.
type SeedsApplyResponse struct {
	Applied     []string `json:"applied"`
	CatalogHash string   `json:"catalog_hash"`
}

// SeedsSkipResponse is POST /profile/seeds/skip.
type SeedsSkipResponse struct {
	Skipped     bool   `json:"skipped"`
	CatalogHash string `json:"catalog_hash"`
}

// SeedsReimportRequest is POST /profile/seeds/reimport.
type SeedsReimportRequest struct {
	Units  []string `json:"units,omitempty"`
	Leaves []string `json:"leaves,omitempty"`
}

// SeedsReimportResponse is the reimport response.
type SeedsReimportResponse struct {
	Applied     []string       `json:"applied"`
	Values      map[string]any `json:"values"`
	Revision    int64          `json:"revision"`
	CatalogHash string         `json:"catalog_hash"`
}

// ProfileResetRequest is POST /profile/reset. Omitted keep flags default to
// preserving API configs/connections and secrets; pass false only to opt in
// to deleting them.
type ProfileResetRequest struct {
	KeepConnections *bool `json:"keep_connections,omitempty"`
	KeepSecrets     *bool `json:"keep_secrets,omitempty"`
}

// ProfileResetResponse is the reset response.
type ProfileResetResponse struct {
	Values      map[string]any `json:"values"`
	Revision    int64          `json:"revision"`
	CatalogHash string         `json:"catalog_hash"`
}
