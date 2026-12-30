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
	// IdleLogoutMinutes ends a session after this time without activity; 0 never.
	IdleLogoutMinutes int64 `json:"idle_logout_minutes"`
	// UI is the interface the account lands in; empty while it never got one.
	UI string `json:"ui"`
	// MediaLimitBytes is the most its media files may take; 0 no limit.
	MediaLimitBytes int64 `json:"media_limit_bytes"`
	CreatedAt       int64 `json:"created_at"`
	UpdatedAt       int64 `json:"updated_at"`
	Revision        int64 `json:"revision"`
}

func accountFromAuth(a auth.Account) Account {
	return Account{
		ID:                a.ID,
		Username:          a.Username,
		IsAdmin:           a.IsAdmin,
		Active:            a.Active,
		HasPassword:       a.HasPassword,
		IdleLogoutMinutes: a.IdleLogoutMinutes,
		UI:                a.UI,
		MediaLimitBytes:   a.MediaLimitBytes,
		CreatedAt:         a.CreatedAt,
		UpdatedAt:         a.UpdatedAt,
		Revision:          a.Revision,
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

// AuthStatusResponse is GET /auth/status. Mode, login_required, and auto_login
// are derived from account rows, never stored.
type AuthStatusResponse struct {
	Mode          string `json:"mode"`
	HasAccounts   bool   `json:"has_accounts"`
	UserCount     int64  `json:"user_count"`
	LoginRequired bool   `json:"login_required"`
	AutoLogin     bool   `json:"auto_login"`
	SetupAllowed  bool   `json:"setup_allowed"`
	// SetupCodeRequired: this client is not on the server's machine, so the
	// first setup needs the code from the server's log and a password.
	SetupCodeRequired bool `json:"setup_code_required,omitempty"`
	Authenticated     bool `json:"authenticated"`
	StepUpRequired    bool `json:"step_up_required"`
	// SessionID names the caller's session: another id means a new sign-in.
	SessionID string `json:"session_id,omitempty"`
	// RestoreID names the last restored backup, for signed-in callers: another
	// id means the data was replaced since. Absent when nothing was restored.
	RestoreID string `json:"restore_id,omitempty"`
	// Server is what the first setup asks about, while no account exists.
	Server  *ServerSetup `json:"server,omitempty"`
	Account *Account     `json:"account,omitempty"`
}

// SetupRequest is POST /auth/setup. Password is optional; empty creates a
// passwordless admin (sole active passwordless admin auto-enters on loopback).
type SetupRequest struct {
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
	// SetupCode is the code from the server's log, needed from another machine.
	SetupCode string `json:"setup_code,omitempty"`
	// Settings is a system config patch chosen together with the account. A
	// chosen address applies at once.
	Settings map[string]any `json:"settings,omitempty"`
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

// IdleLogoutRequest is PUT /account/idle-logout. 0 turns it off.
type IdleLogoutRequest struct {
	Minutes int64 `json:"minutes"`
}

// ActivityRequest is POST /account/activity: how long ago someone last used a
// window of this session.
type ActivityRequest struct {
	IdleMs int64 `json:"idle_ms"`
}

// ClearPasswordRequest is POST /account/password/clear. CurrentPassword is
// required when the account currently has a password.
type ClearPasswordRequest struct {
	CurrentPassword string `json:"current_password,omitempty"`
}

// AccountsResponse is GET /admin/accounts.
type AccountsResponse struct {
	Accounts []Account `json:"accounts"`
}

// CreateAccountRequest is POST /admin/accounts. An active account requires
// Password; Invite creates an inactive passwordless account pending
// invitation acceptance. ActorPassword sets the acting admin's own password
// in the same transaction when the actor has none.
type CreateAccountRequest struct {
	Username      string `json:"username"`
	IsAdmin       bool   `json:"is_admin"`
	Password      string `json:"password,omitempty"`
	Invite        bool   `json:"invite,omitempty"`
	ActorPassword string `json:"actor_password,omitempty"`
}

// UpdateAccountRequest is PATCH /admin/accounts/{id}. Nil fields are unchanged.
// ClearPassword clears the target password when it is the sole account row and
// is mutually exclusive with Password.
type UpdateAccountRequest struct {
	ExpectedRevision int64   `json:"expected_revision"`
	Username         *string `json:"username,omitempty"`
	IsAdmin          *bool   `json:"is_admin,omitempty"`
	Active           *bool   `json:"active,omitempty"`
	Password         *string `json:"password,omitempty"`
	ClearPassword    bool    `json:"clear_password,omitempty"`
	// MediaLimitBytes is the media limit; 0 takes it away.
	MediaLimitBytes *int64 `json:"media_limit_bytes,omitempty"`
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

// SystemConfigPatchRequest is PATCH /admin/system-config.
type SystemConfigPatchRequest struct {
	ExpectedRevision int64          `json:"expected_revision"`
	Patch            map[string]any `json:"patch,omitempty"`
	Clear            []string       `json:"clear,omitempty"`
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
	// ServerCompressionAvailable is the administrator's server compression
	// switch. A profile's server opt-in has no effect while it is false.
	ServerCompressionAvailable bool `json:"server_compression_available"`
	// ServerCompressionReady reports whether the server engine can compress
	// right now. While false, turns wait uncompressed and are retried.
	ServerCompressionReady bool `json:"server_compression_ready"`
	// ServerCompressionBlock names what somebody has to change before the server
	// can compress: "not_installed" or "off" (the companion). Empty means nothing, or a
	// cause that may pass by itself.
	ServerCompressionBlock string `json:"server_compression_block"`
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
