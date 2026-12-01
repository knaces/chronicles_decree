package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
)

// execer is satisfied by *sql.DB and writeTx, so a repo operation can run
// standalone or inside a caller-owned transaction without a second copy of
// its SQL.
type execer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// ChatTurnSeed is one chatlog row written with a new session.
type ChatTurnSeed struct {
	Role     string
	Member   *int64
	Text     string
	Summary  string
	Origin   string
	Position float64
	Meta     TurnMeta
}

// InitChatSession writes a new chat session's settings, fixed roster rows,
// seeded rows, and the opening greeting in one transaction. Fixed rows keep
// their ids (row 0 is the original user); seeded rows are assigned the next
// reserved party id. Used by chat.Manager.CreateSession so a failure can never
// leave a chat with half-applied settings or a partial roster.
func (m *Manager) InitChatSession(ctx context.Context, chatID int64, values map[string]string, fixed, seed []PartyMember, greeting *ChatTurnSeed) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: init chat begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	for key, value := range values {
		if err := upsertSetting(ctx, tx, key, value); err != nil {
			return err
		}
	}
	for _, p := range fixed {
		if err := putPartyMember(ctx, tx, p); err != nil {
			return err
		}
	}
	for _, p := range seed {
		id, err := nextPartyIDTx(ctx, tx)
		if err != nil {
			return err
		}
		p.ID = id
		if err := putPartyMember(ctx, tx, p); err != nil {
			return err
		}
	}
	if greeting != nil {
		if _, err := insertChatTurnAtTx(ctx, tx, greeting.Role, greeting.Member, greeting.Text,
			greeting.Summary, greeting.Origin, greeting.Position, greeting.Meta); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: init chat commit: %w", err)
	}
	return nil
}

// PutPartyMembers upserts a roster in one transaction, preserving ids.
// Used by branching, where roster ids are chat-local and copied as-is.
func (m *Manager) PutPartyMembers(ctx context.Context, chatID int64, members []PartyMember) error {
	if len(members) == 0 {
		return nil
	}
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: put party begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	for _, p := range members {
		if err := putPartyMember(ctx, tx, p); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: put party commit: %w", err)
	}
	return nil
}

// GetPartyMember returns one roster row.
func (m *Manager) GetPartyMember(ctx context.Context, chatID, memberID int64) (PartyMember, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return PartyMember{}, err
	}
	var p PartyMember
	var config sql.NullString
	err = db.QueryRowContext(ctx,
		`SELECT id, persona, config FROM party WHERE id = ?`, memberID).
		Scan(&p.ID, &p.Persona, &config)
	if errors.Is(err, sql.ErrNoRows) {
		return PartyMember{}, fmt.Errorf("storage: party member %d: %w", memberID, ErrNotFound)
	}
	if err != nil {
		return PartyMember{}, fmt.Errorf("storage: get party member %d: %w", memberID, err)
	}
	if config.Valid {
		p.Config = config.String
	}
	return p, nil
}

// BumpSettingInt atomically increments a numeric universe_settings value and
// returns the new value. One statement, so concurrent auto-trigger checks
// cannot lose an increment.
func (m *Manager) BumpSettingInt(ctx context.Context, chatID int64, key string) (int64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	var next int64
	err = db.QueryRowContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', ?, '1')
		 ON CONFLICT(type, key) DO UPDATE SET
		   value = CAST(COALESCE(universe_settings.value, '0') AS INTEGER) + 1
		 RETURNING CAST(value AS INTEGER)`, key).Scan(&next)
	if err != nil {
		return 0, fmt.Errorf("storage: bump setting %q: %w", key, err)
	}
	return next, nil
}

// upsertSetting writes one universe_settings row through any execer.
func upsertSetting(ctx context.Context, ex execer, key, value string) error {
	if _, err := ex.ExecContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', ?, ?)
		 ON CONFLICT (type, key) DO UPDATE SET value = excluded.value`,
		key, value,
	); err != nil {
		return fmt.Errorf("storage: set universe setting %q: %w", key, err)
	}
	return nil
}

// putPartyMember upserts one roster row through any execer.
func putPartyMember(ctx context.Context, ex execer, p PartyMember) error {
	if _, err := ex.ExecContext(ctx,
		`INSERT INTO party (id, persona, config) VALUES (?, ?, ?)
		 ON CONFLICT (id) DO UPDATE SET persona=excluded.persona, config=excluded.config`,
		p.ID, p.Persona, p.Config,
	); err != nil {
		return fmt.Errorf("storage: put party member %d: %w", p.ID, err)
	}
	return nil
}

// nextPartyIDTx reserves a monotonic party id inside a transaction: the
// counter never recycles an id after deletion, and id 0 stays the user row.
func nextPartyIDTx(ctx context.Context, tx writeTx) (int64, error) {
	var maxID int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id), 0) FROM party`).Scan(&maxID); err != nil {
		return 0, fmt.Errorf("storage: party max id: %w", err)
	}
	var raw sql.NullString
	err := tx.QueryRowContext(ctx,
		`SELECT value FROM universe_settings WHERE type='config' AND key='party.next_id'`).
		Scan(&raw)
	next := int64(1)
	if err == nil && raw.Valid {
		if parsed, parseErr := strconv.ParseInt(raw.String, 10, 64); parseErr == nil && parsed > next {
			next = parsed
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("storage: read party next id: %w", err)
	}
	if next <= maxID {
		next = maxID + 1
	}
	if err := upsertSetting(ctx, tx, "party.next_id", strconv.FormatInt(next+1, 10)); err != nil {
		return 0, fmt.Errorf("storage: reserve party id: %w", err)
	}
	return next, nil
}
