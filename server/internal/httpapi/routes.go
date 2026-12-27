package httpapi

import (
	"net/http"

	"chronicles-decree/server/internal/space"
)

// handlers holds the edge dependencies for handler methods.
type handlers struct {
	deps Deps
}

// RegisterRoutes registers the base routes into reg. It is callable with zero
// Deps for metadata collection (docsgen); handlers are never invoked then.
func RegisterRoutes(reg *Registry, deps Deps) {
	h := &handlers{deps: deps}

	// Global / auth / account / admin.
	Register[NoRequest, HealthResponse](reg, http.MethodGet, "/healthz",
		"Liveness check", AccessPublic, h.health)

	Register[NoRequest, CapabilitiesResponse](reg, http.MethodGet, "/capabilities",
		"API version, feature flags, and build version handshake", AccessPublic, h.capabilities)

	Register[NoRequest, AuthStatusResponse](reg, http.MethodGet, "/auth/status",
		"Derived auth state, setup availability, and current session state", AccessPublic, h.authStatus)

	Register[SetupRequest, SessionResponse](reg, http.MethodPost, "/auth/setup",
		"Create the first admin account (loopback only, when no accounts exist)", AccessPublic, h.setup)

	Register[LoginRequest, SessionResponse](reg, http.MethodPost, "/auth/login",
		"Log in with username and password", AccessPublic, h.login)

	Register[Empty, SessionResponse](reg, http.MethodPost, "/auth/refresh",
		"Rotate the session using the refresh cookie", AccessPublic, h.refresh)

	Register[Empty, Empty](reg, http.MethodPost, "/auth/logout",
		"Revoke the session and clear cookies", AccessPublic, h.logout)

	Register[AcceptInvitationRequest, SessionResponse](reg, http.MethodPost, "/invitations/accept",
		"Accept an invitation by setting a password and opening a session", AccessPublic, h.acceptInvitation)

	Register[NoRequest, AccountResponse](reg, http.MethodGet, "/account",
		"Current authenticated account", AccessSession, h.account)

	Register[UpdateProfileRequest, AccountResponse](reg, http.MethodPatch, "/account",
		"Change the current account display name and note", AccessSession, h.updateProfile)

	Register[StepUpRequest, StepUpResponse](reg, http.MethodPost, "/auth/step-up",
		"Re-verify the account password and rebind session signals", AccessSession, h.stepUp)

	Register[ChangePasswordRequest, Empty](reg, http.MethodPost, "/account/password",
		"Change the current account password and revoke all session families", AccessSession, h.changePassword)

	Register[ClearPasswordRequest, Empty](reg, http.MethodPost, "/account/password/clear",
		"Clear the current account password when it is the only account", AccessSession, h.clearPassword)

	Register[NoRequest, AccountsResponse](reg, http.MethodGet, "/admin/accounts",
		"List all accounts", AccessAdmin, h.listAccounts)

	Register[CreateAccountRequest, AccountResponse](reg, http.MethodPost, "/admin/accounts",
		"Create an active passworded account or an inactive invited account", AccessAdmin, h.createAccount)

	Register[UpdateAccountRequest, AccountResponse](reg, http.MethodPatch, "/admin/accounts/{id}",
		"Update an account (username, admin flag, active flag, password reset/clear)", AccessAdmin, h.updateAccount)

	Register[DeleteAccountRequest, Empty](reg, http.MethodDelete, "/admin/accounts/{id}",
		"Delete an account and its space files", AccessAdmin, h.deleteAccount)

	Register[Empty, InvitationResponse](reg, http.MethodPost, "/admin/accounts/{id}/invitations",
		"Create an invitation for an inactive passwordless account", AccessAdmin, h.createInvitation)

	Register[NoRequest, SystemConfigResponse](reg, http.MethodGet, "/admin/system-config",
		"Get system config overrides and revision", AccessAdmin, h.getSystemConfig)

	Register[SystemConfigPatchRequest, SystemConfigPatchResponse](reg, http.MethodPatch, "/admin/system-config",
		"Patch system config overrides", AccessAdmin, h.patchSystemConfig)

	// Profile / defaults / seeds.
	Register[NoRequest, space.VectorStatus](reg, http.MethodGet, "/profile/vectors",
		"Whether lore is matched by meaning, and what is missing", AccessSession, h.profileVectors)
	Register[NoRequest, ProfileEffectiveResponse](reg, http.MethodGet, "/profile/effective",
		"Effective profile config values (defaults overlaid by user config)", AccessSession, h.profileEffective)

	Register[NoRequest, DefaultsResponse](reg, http.MethodGet, "/defaults",
		"Shipped catalogs, define metadata, catalog hash, skip state, and provenance", AccessSession, h.defaults)

	Register[NoRequest, ProfileConfigResponse](reg, http.MethodGet, "/profile/config",
		"Stored profile config values and revision", AccessSession, h.getProfileConfig)

	Register[ProfileConfigPatchRequest, ProfileConfigResponse](reg, http.MethodPatch, "/profile/config",
		"Patch stored profile config with revision CAS", AccessSession, h.patchProfileConfig)

	Register[Empty, SeedsApplyResponse](reg, http.MethodPost, "/profile/seeds/apply",
		"Apply missing shipped seed leaves", AccessSession, h.applySeeds)

	Register[Empty, SeedsSkipResponse](reg, http.MethodPost, "/profile/seeds/skip",
		"Record a skip marker for the current defaults catalog hash", AccessSession, h.skipSeeds)

	Register[SeedsReimportRequest, SeedsReimportResponse](reg, http.MethodPost, "/profile/seeds/reimport",
		"Reimport selected seed units or leaves from shipped defaults", AccessSession, h.reimportSeeds)

	Register[ProfileResetRequest, ProfileResetResponse](reg, http.MethodPost, "/profile/reset",
		"Reset profile config, provenance, and seed markers, then re-apply seeds", AccessSession, h.resetProfile)

	// Domain route modules register through their own files and
	// module functions; the base route list never edits another module's file.
	// Nil Module selects the default domain modules; an explicit empty slice
	// disables modules for base-only registration.
	mods := deps.Modules
	if mods == nil {
		mods = DefaultRouteModules()
	}
	for _, mod := range mods {
		if mod != nil {
			mod(reg, deps)
		}
	}
}
