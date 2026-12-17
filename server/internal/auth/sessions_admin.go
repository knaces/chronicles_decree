package auth

import (
	"context"
	"errors"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// SessionInfo is the public metadata view of a session family. It never
// exposes refresh token hashes or plaintext credentials. BoundUserAgentHash is
// the stored SHA-256 hex hash of the login User-Agent; BoundIPPrefix is the
// stored /24 (IPv4) or /48 (IPv6) prefix, never the full address.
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

func sessionInfoFromRow(f familyRow, currentFamilyID string) SessionInfo {
	return SessionInfo{
		ID:                 f.ID,
		DeviceID:           f.DeviceID,
		SigningKeyID:       f.SigningKeyID,
		Current:            currentFamilyID != "" && f.ID == currentFamilyID,
		Generation:         f.Generation,
		BoundUserAgentHash: f.BoundUserAgent,
		BoundIPPrefix:      f.BoundIPPrefix,
		IssuedAt:           f.IssuedAt,
		ExpiresAt:          f.ExpiresAt,
		GraceUntil:         f.GraceUntil,
		StepUpAt:           f.StepupAt,
		RevokedAt:          f.RevokedAt,
		CreatedAt:          f.CreatedAt,
		UpdatedAt:          f.UpdatedAt,
		Revision:           f.Revision,
	}
}

// ListSessions returns every session family of the account (active and
// revoked, metadata only) newest first. Current marks ac.FamilyID.
func (m *Manager) ListSessions(ctx context.Context, ac AuthContext) ([]SessionInfo, error) {
	if ac.Account.ID == "" {
		return nil, apperr.Unauthorized("missing session")
	}
	out := make([]SessionInfo, 0)
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx,
			`SELECT `+familyColumns+` FROM session_family WHERE account_id = ? ORDER BY created_at DESC, id DESC`,
			ac.Account.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			f, err := scanFamily(rowsAdapter{rows: rows})
			if err != nil {
				return err
			}
			out = append(out, sessionInfoFromRow(f, ac.FamilyID))
		}
		return rows.Err()
	})
	if err != nil {
		return nil, normalizeErr(err)
	}
	return out, nil
}

// RevokeSession revokes one session family belonging to the caller's account.
// A family of another account (or an unknown id) returns not_found. Revoking an
// already-revoked family is idempotent and returns the current row without
// bumping its revision. A successful revoke uses revision CAS and records
// session_revoked.
func (m *Manager) RevokeSession(ctx context.Context, ac AuthContext, familyID string) (SessionInfo, error) {
	if ac.Account.ID == "" {
		return SessionInfo{}, apperr.Unauthorized("missing session")
	}
	if familyID == "" {
		return SessionInfo{}, apperr.NotFound("session not found")
	}
	nowMs := m.nowMs()
	var out SessionInfo
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		f, err := loadFamily(ctx, tx, familyID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("session not found")
		}
		if err != nil {
			return err
		}
		if f.AccountID != ac.Account.ID {
			return apperr.NotFound("session not found")
		}
		if f.RevokedAt == 0 {
			matched, err := storage.ExecCAS(ctx, tx,
				`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND revoked_at = 0`,
				nowMs, nowMs, f.ID, f.Revision)
			if err != nil {
				return err
			}
			if !matched {
				return apperr.Conflict("session was modified concurrently", nil)
			}
			f.RevokedAt = nowMs
			f.UpdatedAt = nowMs
			f.Revision++
			m.auditTx(ctx, tx, ac.Account.ID, AuditEventSessionRevoked, map[string]any{
				"family_id": f.ID,
				"current":   f.ID == ac.FamilyID,
			})
		}
		out = sessionInfoFromRow(f, ac.FamilyID)
		return nil
	})
	if err != nil {
		return SessionInfo{}, normalizeErr(err)
	}
	return out, nil
}

// RevokeOtherSessions revokes every non-revoked session family of the account
// except ac.FamilyID and returns the count revoked. Records sessions_revoked.
func (m *Manager) RevokeOtherSessions(ctx context.Context, ac AuthContext) (int64, error) {
	if ac.Account.ID == "" {
		return 0, apperr.Unauthorized("missing session")
	}
	nowMs := m.nowMs()
	var revoked int64
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		res, err := tx.Exec(ctx,
			`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE account_id = ? AND revoked_at = 0 AND id <> ?`,
			nowMs, nowMs, ac.Account.ID, ac.FamilyID)
		if err != nil {
			return err
		}
		revoked, err = res.RowsAffected()
		if err != nil {
			return err
		}
		m.auditTx(ctx, tx, ac.Account.ID, AuditEventSessionsRevoked, map[string]any{
			"count":             revoked,
			"current_family_id": ac.FamilyID,
			"reason":            "revoke_others",
		})
		return nil
	})
	if err != nil {
		return 0, normalizeErr(err)
	}
	return revoked, nil
}

// RevokeAllSessions is the admin kick-all action: it revokes every non-revoked
// session family across all accounts and returns the count revoked. Records
// sessions_kicked with an empty account id.
func (m *Manager) RevokeAllSessions(ctx context.Context) (int64, error) {
	nowMs := m.nowMs()
	var revoked int64
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		res, err := tx.Exec(ctx,
			`UPDATE session_family SET revoked_at = ?, updated_at = ?, revision = revision + 1 WHERE revoked_at = 0`,
			nowMs, nowMs)
		if err != nil {
			return err
		}
		revoked, err = res.RowsAffected()
		if err != nil {
			return err
		}
		m.auditTx(ctx, tx, "", AuditEventSessionsKicked, map[string]any{"count": revoked})
		return nil
	})
	if err != nil {
		return 0, normalizeErr(err)
	}
	return revoked, nil
}
