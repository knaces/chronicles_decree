// Session settings repos (universe_settings + party tables in
// Chat_[ID].db). Key/value settings carry the session's universe
// references; party is the membership roster.
//
// All universe_settings rows use type='config' (single convention).
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

// SetUniverseSetting upserts one universe_settings key/value row.
func (m *Manager) SetUniverseSetting(ctx context.Context, chatID int64, key, value string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', ?, ?)
		 ON CONFLICT (type, key) DO UPDATE SET value = excluded.value`,
		key, value,
	); err != nil {
		return fmt.Errorf("storage: set universe setting %q: %w", key, err)
	}
	return nil
}

// SetUniverseSettings upserts a batch of config rows in one transaction.
// Used by the settings patch so a partially invalid patch cannot leave
// half-applied changes.
func (m *Manager) SetUniverseSettings(ctx context.Context, chatID int64, values map[string]string) error {
	if len(values) == 0 {
		return nil
	}
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("storage: settings begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	for key, value := range values {
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO universe_settings (type, key, value) VALUES ('config', ?, ?)
			 ON CONFLICT (type, key) DO UPDATE SET value = excluded.value`,
			key, value,
		); err != nil {
			return fmt.Errorf("storage: set universe setting %q: %w", key, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: settings commit: %w", err)
	}
	return nil
}

// GetUniverseSetting returns one universe_settings value. Empty
// string, no error when missing (settings are sparse).
func (m *Manager) GetUniverseSetting(ctx context.Context, chatID int64, key string) (string, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return "", err
	}
	var value sql.NullString
	err = db.QueryRowContext(ctx,
		`SELECT value FROM universe_settings WHERE type='config' AND key=?`, key,
	).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("storage: get universe setting %q: %w", key, err)
	}
	return value.String, nil
}

// GetUniverseSettings returns all config settings in one round trip.
func (m *Manager) GetUniverseSettings(ctx context.Context, chatID int64) (map[string]string, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT key, value FROM universe_settings WHERE type='config'`)
	if err != nil {
		return nil, fmt.Errorf("storage: list universe settings: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var key string
		var value sql.NullString
		if err := rows.Scan(&key, &value); err != nil {
			return nil, fmt.Errorf("storage: scan universe setting: %w", err)
		}
		out[key] = value.String
	}
	return out, rows.Err()
}

// TouchActivity stamps chat.last_activity to now (the spec's
// ts_lastactivity clock for the same-session rule).
func (m *Manager) TouchActivity(ctx context.Context, chatID int64) error {
	return m.SetUniverseSetting(ctx, chatID, SettingLastActivity,
		fmt.Sprintf("%d", time.Now().Unix()))
}

// LastActivity returns the chat.last_activity unix seconds (0 when
// never touched).
func (m *Manager) LastActivity(ctx context.Context, chatID int64) (int64, error) {
	raw, err := m.GetUniverseSetting(ctx, chatID, SettingLastActivity)
	if err != nil {
		return 0, err
	}
	if raw == "" {
		return 0, nil
	}
	var ts int64
	if _, err := fmt.Sscanf(raw, "%d", &ts); err != nil {
		return 0, fmt.Errorf("storage: bad last_activity %q: %w", raw, err)
	}
	return ts, nil
}

// SettingLastActivity is the activity-timer key (universe_settings).
// Exported so the scroll engine reads the same clock the chat engine
// writes.
const SettingLastActivity = "chat.last_activity"

// DeletePartyMember removes one party row (id 0 = the original user is
// normally permanent; callers decide).
func (m *Manager) DeletePartyMember(ctx context.Context, chatID, memberID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, `DELETE FROM party WHERE id = ?`, memberID)
	if err != nil {
		return fmt.Errorf("storage: delete party member %d: %w", memberID, err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("storage: party member %d: %w", memberID, ErrNotFound)
	}
	return nil
}

// PartyMember is one party roster row. Per spec: id 0 = original user;
// persona references a character sheet; LLM-ness lives in Config.
type PartyMember struct {
	ID      int64
	Persona int64
	Config  string // JSON blob; character package owns its types
}

// PutPartyMember upserts one party row (id assigned by the caller).
func (m *Manager) PutPartyMember(ctx context.Context, chatID int64, p PartyMember) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO party (id, persona, config) VALUES (?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET persona=excluded.persona, config=excluded.config`,
		p.ID, p.Persona, p.Config,
	); err != nil {
		return fmt.Errorf("storage: put party member %d: %w", p.ID, err)
	}
	return nil
}

// ListPartyMembers returns the roster in id order.
func (m *Manager) ListPartyMembers(ctx context.Context, chatID int64) ([]PartyMember, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx, `SELECT id, persona, config FROM party ORDER BY id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list party: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []PartyMember
	for rows.Next() {
		var p PartyMember
		var config sql.NullString
		if err := rows.Scan(&p.ID, &p.Persona, &config); err != nil {
			return nil, fmt.Errorf("storage: scan party: %w", err)
		}
		if config.Valid {
			p.Config = config.String
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
