package auth

import (
	"context"
	"encoding/base64"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// SigningKeyInfo is the public metadata view of a token signing key. The
// secret is never exposed.
type SigningKeyInfo struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"created_at"`
	RetiredAt int64  `json:"retired_at"`
}

// RotateSigningKey retires the currently active signing key (retired_at=now),
// inserts a fresh random 32-byte active key, and re-keys every non-revoked
// session family to the new key id (re-deriving its stored refresh hash) in
// one transaction, leaving exactly one active row. Tokens signed with a
// retired kid are rejected by the family kid check; new tokens are signed with
// the new key id. Records key_rotated. Returns the new active key's metadata.
func (m *Manager) RotateSigningKey(ctx context.Context) (SigningKeyInfo, error) {
	newID, err := randomHex(randomIDBytes)
	if err != nil {
		return SigningKeyInfo{}, apperr.Internal(err)
	}
	secret, err := randomBytes(signingKeySecretBytes)
	if err != nil {
		return SigningKeyInfo{}, apperr.Internal(err)
	}
	nowMs := m.nowMs()

	// Serialize rotations so the in-memory active key id follows commit order.
	m.keysRotateMu.Lock()
	defer m.keysRotateMu.Unlock()

	var retiredID string
	var rekeyed int64
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM signing_key WHERE retired_at = 0 ORDER BY created_at ASC, id ASC`)
		if err != nil {
			return err
		}
		var activeIDs []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			activeIDs = append(activeIDs, id)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if len(activeIDs) > 0 {
			retiredID = activeIDs[len(activeIDs)-1]
		}
		if _, err := tx.Exec(ctx, `UPDATE signing_key SET retired_at = ? WHERE retired_at = 0`, nowMs); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`INSERT INTO signing_key (id, secret, created_at, retired_at) VALUES (?, ?, ?, 0)`,
			newID, base64.RawStdEncoding.EncodeToString(secret), nowMs); err != nil {
			return err
		}
		// Re-key every non-revoked family to the new kid and refresh hash so
		// retired kids no longer validate for existing families.
		famRows, err := tx.Query(ctx, `SELECT `+familyColumns+` FROM session_family WHERE revoked_at = 0 ORDER BY id ASC`)
		if err != nil {
			return err
		}
		var families []familyRow
		for famRows.Next() {
			f, err := scanFamily(famRows)
			if err != nil {
				famRows.Close()
				return err
			}
			families = append(families, f)
		}
		if err := famRows.Err(); err != nil {
			famRows.Close()
			return err
		}
		if err := famRows.Close(); err != nil {
			return err
		}
		for _, f := range families {
			next := f
			next.SigningKeyID = newID
			next.GraceUntil = 0
			next.UpdatedAt = nowMs
			winning, err := signTokenWithSecret(tokenPayload{
				T:   tokenTypeRefresh,
				Kid: newID,
				Sub: next.AccountID,
				Fam: next.ID,
				Dev: next.DeviceID,
				Gen: next.Generation,
				Iat: next.IssuedAt,
				Exp: next.ExpiresAt,
			}, secret)
			if err != nil {
				return apperr.Internal(err)
			}
			matched, err := storage.ExecCAS(ctx, tx,
				`UPDATE session_family SET signing_key_id = ?, refresh_hash = ?, grace_until = 0, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
				newID, sha256Hex(winning), nowMs, f.ID, f.Revision)
			if err != nil {
				return err
			}
			if !matched {
				return apperr.Conflict("session was modified concurrently", nil)
			}
			rekeyed++
		}
		detail := map[string]any{"key_id": newID, "rekeyed_families": rekeyed}
		if retiredID != "" {
			detail["retired_key_id"] = retiredID
		}
		m.auditTx(ctx, tx, "", AuditEventKeyRotated, detail)
		return nil
	})
	if err != nil {
		return SigningKeyInfo{}, normalizeErr(err)
	}

	m.keysMu.Lock()
	if m.keys == nil {
		m.keys = make(map[string][]byte)
	}
	m.keys[newID] = secret
	// Retired secrets are dead weight: every non-revoked family was re-keyed
	// to the new kid above and verification rejects a family kid mismatch
	// before any key lookup, so drop the retired secret bytes from memory.
	delete(m.keys, retiredID)
	m.activeKeyID = newID
	m.keysMu.Unlock()

	return SigningKeyInfo{ID: newID, CreatedAt: nowMs, RetiredAt: 0}, nil
}
