package auth

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"chronicles-decree/server/internal/storage"
)

// Audit event names stored in auth_audit.event.
const (
	AuditEventSetup               = "setup"
	AuditEventAutoEnter           = "auto_enter"
	AuditEventLogin               = "login"
	AuditEventLoginFailed         = "login_failed"
	AuditEventLogout              = "logout"
	AuditEventPasswordChanged     = "password_changed"
	AuditEventPasswordCleared     = "password_cleared"
	AuditEventInvitationCreated   = "invitation_created"
	AuditEventInvitationAccepted  = "invitation_accepted"
	AuditEventStepUp              = "step_up"
	AuditEventSessionRevoked      = "session_revoked"
	AuditEventSessionsRevoked     = "sessions_revoked"
	AuditEventSessionsKicked      = "sessions_kicked"
	AuditEventKeyRotated          = "key_rotated"
	AuditEventServerUpdated       = "server_updated"
	AuditEventAccountCreated      = "account_created"
	AuditEventAccountUpdated      = "account_updated"
	AuditEventAccountDeleted      = "account_deleted"
	AuditEventSystemConfigPatched = "system_config_patched"
	AuditEventBackupCreated       = "backup_created"
	AuditEventBackupDeleted       = "backup_deleted"
	AuditEventRestoreStaged       = "restore_staged"
	AuditEventRestoreCancelled    = "restore_cancelled"
	AuditEventBackupRestored      = "backup_restored"
	AuditEventRestartRequested    = "restart_requested"
	AuditEventRelistenRequested   = "relisten_requested"
	AuditEventCompanionControlled = "companion_controlled"
	AuditEventHomeAccessChanged   = "home_access_changed"
	AuditEventKeysExported        = "keys_exported"
)

const (
	defaultAuditLimit = 50
	maxAuditLimit     = 200
)

// AuditEvent is one auth audit record. Detail is a JSON object of non-secret
// metadata (ids, flags, IP prefixes); tokens, passwords, hashes, and full IPs
// are never stored.
type AuditEvent struct {
	ID        string         `json:"id"`
	AccountID string         `json:"account_id"`
	Event     string         `json:"event"`
	Detail    map[string]any `json:"detail"`
	CreatedAt int64          `json:"created_at"`
}

func auditDetailJSON(detail map[string]any) string {
	if len(detail) == 0 {
		return "{}"
	}
	b, err := json.Marshal(detail)
	if err != nil {
		return "{}"
	}
	return string(b)
}

// auditTx appends an audit row inside an existing transaction. Failures are
// deliberately ignored: auditing is best-effort and never rolls back or fails
// the security action. Callers pass metadata only (no secrets/tokens/passwords
// or full IPs).
func (m *Manager) auditTx(ctx context.Context, tx storage.Tx, accountID, event string, detail map[string]any) {
	_ = m.insertAuditTx(ctx, tx, accountID, event, detail)
}

func (m *Manager) insertAuditTx(ctx context.Context, tx storage.Tx, accountID, event string, detail map[string]any) error {
	return insertAuditRowTx(ctx, tx, accountID, event, detail, m.nowMs())
}

func insertAuditRowTx(ctx context.Context, tx storage.Tx, accountID, event string, detail map[string]any, nowMs int64) error {
	id, err := randomHex(randomIDBytes)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx,
		`INSERT INTO auth_audit (id, account_id, event, detail_json, created_at) VALUES (?,?,?,?,?)`,
		id, accountID, event, auditDetailJSON(detail), nowMs)
	return err
}

// audit appends an audit row in its own transaction. Failures are ignored so
// audit storage problems never fail the primary auth operation. Must not be
// called from inside a Read/Write callback (single-connection storage).
func (m *Manager) audit(ctx context.Context, accountID, event string, detail map[string]any) {
	_ = m.db.Write(ctx, func(tx storage.Tx) error {
		m.auditTx(ctx, tx, accountID, event, detail)
		return nil
	})
}

// auditLoginFailure records a failed login without linking it to an account or
// username (no enumeration): IP prefix and a generic reason only.
func (m *Manager) auditLoginFailure(ctx context.Context, ci ClientInfo) {
	detail := map[string]any{"reason": "invalid_credentials"}
	if prefix := ipPrefix(ci.IP); prefix != "" {
		detail["ip_prefix"] = prefix
	}
	m.audit(ctx, "", AuditEventLoginFailed, detail)
}

// RecordAudit appends an admin/security audit event in its own transaction.
// Best-effort: failures never fail or roll back the audited action. Callers
// pass non-secret metadata only (ids, flags, keys, counts).
func (m *Manager) RecordAudit(ctx context.Context, accountID, event string, detail map[string]any) {
	if m == nil || event == "" {
		return
	}
	m.audit(ctx, accountID, event, detail)
}

// ListAudit returns audit events newest first (created_at desc, id desc).
// accountID empty returns every account's events. limit <= 0 uses the default
// 50; limit is clamped to 200. Detail is always a JSON object.
func (m *Manager) ListAudit(ctx context.Context, accountID string, limit int) ([]AuditEvent, error) {
	if limit <= 0 {
		limit = defaultAuditLimit
	} else if limit > maxAuditLimit {
		limit = maxAuditLimit
	}
	out := make([]AuditEvent, 0)
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		query := `SELECT id, account_id, event, detail_json, created_at FROM auth_audit`
		args := make([]any, 0, 2)
		if accountID != "" {
			query += ` WHERE account_id = ?`
			args = append(args, accountID)
		}
		query += ` ORDER BY created_at DESC, id DESC LIMIT ?`
		args = append(args, limit)
		rows, err := tx.Query(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var ev AuditEvent
			var detailJSON string
			if err := rows.Scan(&ev.ID, &ev.AccountID, &ev.Event, &detailJSON, &ev.CreatedAt); err != nil {
				return err
			}
			ev.Detail = map[string]any{}
			if strings.TrimSpace(detailJSON) != "" {
				var detail map[string]any
				if err := json.Unmarshal([]byte(detailJSON), &detail); err == nil && detail != nil {
					ev.Detail = detail
				}
			}
			out = append(out, ev)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, normalizeErr(err)
	}
	return out, nil
}

// auditRetention is how long audit events are kept.
const auditRetention = 365 * 24 * time.Hour

// pruneTx drops sessions that can no longer be refreshed and old audit events.
// It runs with each new session. The records that are read back stay: the
// builds of EndSessionsOnUpdate and the restores of EndRestoredSessions.
func pruneTx(ctx context.Context, tx storage.Tx, now time.Time) error {
	if _, err := tx.Exec(ctx, `DELETE FROM session_family WHERE expires_at < ?`, now.UnixMilli()); err != nil {
		return err
	}
	// Best effort, as all auditing: it must never keep anyone from signing in.
	_, _ = tx.Exec(ctx, `DELETE FROM auth_audit WHERE created_at < ? AND event NOT IN (?, ?)`,
		now.Add(-auditRetention).UnixMilli(), AuditEventServerUpdated, AuditEventBackupRestored)
	return nil
}
