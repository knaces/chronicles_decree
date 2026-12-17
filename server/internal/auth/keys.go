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

// RotateSigningKey retires the currently active signing key (retired_at=now)
// and inserts a fresh random 32-byte active key in one transaction, leaving
// exactly one active row. Retired keys stay loaded for verification of tokens
// issued before rotation; new tokens are signed with the new key id. Records
// key_rotated. Returns the new active key's metadata.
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
		detail := map[string]any{"key_id": newID}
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
	m.activeKeyID = newID
	m.keysMu.Unlock()

	return SigningKeyInfo{ID: newID, CreatedAt: nowMs, RetiredAt: 0}, nil
}
