package auth

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

const (
	maxDisplayNameRunes = 64
	maxAccountNoteRunes = 2000
)

// cleanProfile trims and validates the optional descriptive account fields.
// Nil means unchanged; an empty value clears the field.
func cleanProfile(displayName, note *string) (*string, *string, error) {
	if displayName != nil {
		v := strings.TrimSpace(*displayName)
		if utf8.RuneCountInString(v) > maxDisplayNameRunes || strings.ContainsFunc(v, unicode.IsControl) {
			return nil, nil, apperr.Validation("display name must be at most 64 characters without control characters", "display_name")
		}
		displayName = &v
	}
	if note != nil {
		v := strings.TrimSpace(*note)
		if utf8.RuneCountInString(v) > maxAccountNoteRunes {
			return nil, nil, apperr.Validation("note must be at most 2000 characters", "note")
		}
		note = &v
	}
	return displayName, note, nil
}

// UpdateProfile lets the signed-in account change its own display name and
// note with revision CAS. It never touches credentials, roles, or sessions.
func (m *Manager) UpdateProfile(ctx context.Context, actor AuthContext, expectedRevision int64, displayName, note *string) (Account, error) {
	displayName, note, err := cleanProfile(displayName, note)
	if err != nil {
		return Account{}, err
	}
	nowMs := m.now().UnixMilli()
	var out Account
	err = m.db.Write(ctx, func(tx storage.Tx) error {
		target, err := loadAccount(ctx, tx, actor.Account.ID)
		if errors.Is(err, storage.ErrNoRows) {
			return apperr.NotFound("account not found")
		}
		if err != nil {
			return err
		}
		if target.Revision != expectedRevision {
			return apperr.Conflict("account was modified", target.Account)
		}
		if displayName != nil {
			target.DisplayName = *displayName
		}
		if note != nil {
			target.Note = *note
		}
		matched, err := storage.ExecCAS(ctx, tx,
			`UPDATE account SET display_name = ?, note = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?`,
			target.DisplayName, target.Note, nowMs, target.ID, expectedRevision)
		if err != nil {
			return err
		}
		if !matched {
			return apperr.Conflict("account was modified", nil)
		}
		target.UpdatedAt, target.Revision = nowMs, expectedRevision+1
		out = target.Account
		m.auditTx(ctx, tx, target.ID, AuditEventAccountUpdated, map[string]any{"actor_id": target.ID})
		return nil
	})
	if err != nil {
		return Account{}, normalizeErr(err)
	}
	return out, nil
}
