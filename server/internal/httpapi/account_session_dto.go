package httpapi

import "chronicles-decree/server/internal/auth"

// SessionInfo is the public session family metadata view (snake_case JSON;
// timestamps unix ms). bound_user_agent_hash is the stored SHA-256 hex hash of
// the login User-Agent; bound_ip_prefix is the stored /24 or /48 prefix. Token
// hashes and plaintext credentials are never exposed.
type SessionInfo struct {
	ID                 string `json:"id"`
	DeviceID           string `json:"device_id"`
	SigningKeyID       string `json:"signing_key_id"`
	Current            bool   `json:"current"`
	Generation         int64  `json:"generation"`
	BoundUserAgentHash string `json:"bound_user_agent_hash"`
	BoundIPPrefix      string `json:"bound_ip_prefix"`
	IssuedAt           int64  `json:"issued_at"`
	ExpiresAt          int64  `json:"expires_at"`
	GraceUntil         int64  `json:"grace_until"`
	StepUpAt           int64  `json:"step_up_at"`
	RevokedAt          int64  `json:"revoked_at"`
	CreatedAt          int64  `json:"created_at"`
	UpdatedAt          int64  `json:"updated_at"`
	Revision           int64  `json:"revision"`
}

func sessionInfoFromAuth(s auth.SessionInfo) SessionInfo {
	return SessionInfo{
		ID:                 s.ID,
		DeviceID:           s.DeviceID,
		SigningKeyID:       s.SigningKeyID,
		Current:            s.Current,
		Generation:         s.Generation,
		BoundUserAgentHash: s.BoundUserAgentHash,
		BoundIPPrefix:      s.BoundIPPrefix,
		IssuedAt:           s.IssuedAt,
		ExpiresAt:          s.ExpiresAt,
		GraceUntil:         s.GraceUntil,
		StepUpAt:           s.StepUpAt,
		RevokedAt:          s.RevokedAt,
		CreatedAt:          s.CreatedAt,
		UpdatedAt:          s.UpdatedAt,
		Revision:           s.Revision,
	}
}

// AccountSessionsResponse is GET /account/sessions.
type AccountSessionsResponse struct {
	Sessions        []SessionInfo `json:"sessions"`
	CurrentFamilyID string        `json:"current_family_id"`
}

// RevokeSessionResponse is DELETE /account/sessions/{id}.
type RevokeSessionResponse struct {
	Revoked SessionInfo `json:"revoked"`
}

// RevokeOtherSessionsResponse is POST /account/sessions/revoke-others.
type RevokeOtherSessionsResponse struct {
	Revoked int64 `json:"revoked"`
}
