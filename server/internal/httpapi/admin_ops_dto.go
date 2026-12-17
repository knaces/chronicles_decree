package httpapi

import "chronicles-decree/server/internal/companion"

// AdminOpsAcceptedResponse is POST /admin/restart and POST /admin/relisten.
type AdminOpsAcceptedResponse struct {
	Accepted bool `json:"accepted"`
}

// CompanionActionResponse is POST /admin/companion/{action}.
type CompanionActionResponse struct {
	Status companion.Status `json:"status"`
}

// KickAllSessionsResponse is POST /admin/sessions/kick-all.
type KickAllSessionsResponse struct {
	Revoked int64 `json:"revoked"`
}

// AdminSigningKey is the public signing key metadata shape.
type AdminSigningKey struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"created_at"`
	RetiredAt int64  `json:"retired_at"`
}

// RotateSigningKeyResponse is POST /admin/keys/rotate.
type RotateSigningKeyResponse struct {
	Key AdminSigningKey `json:"key"`
}

// AdminAuditEvent is one audit event view.
type AdminAuditEvent struct {
	ID        string         `json:"id"`
	AccountID string         `json:"account_id"`
	Event     string         `json:"event"`
	Detail    map[string]any `json:"detail"`
	CreatedAt int64          `json:"created_at"`
}

// AdminAuditResponse is GET /admin/audit.
type AdminAuditResponse struct {
	Events []AdminAuditEvent `json:"events"`
}
