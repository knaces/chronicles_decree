package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
)

// SwipeRecord is one member's durable last-response variant array.
type SwipeRecord struct {
	Member    int64
	Variants  string // JSON [{text,summary}]
	Selected  int
	AnchorID  int64
	Dirty     bool
	UpdatedAt int64
}

func swipeFromRow(scan func(...any) error) (SwipeRecord, error) {
	var r SwipeRecord
	var dirty int
	if err := scan(&r.Member, &r.Variants, &r.Selected, &r.AnchorID, &dirty, &r.UpdatedAt); err != nil {
		return SwipeRecord{}, err
	}
	r.Dirty = dirty != 0
	return r, nil
}

// GetSwipe returns one member's persisted swipe state.
func (m *Manager) GetSwipe(ctx context.Context, chatID, member int64) (SwipeRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return SwipeRecord{}, err
	}
	row := db.QueryRowContext(ctx,
		`SELECT member, variants, selected, anchor_turn_id, dirty, updated_at
		 FROM swipe WHERE member = ?`, member)
	r, err := swipeFromRow(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return SwipeRecord{}, fmt.Errorf("storage: swipe %d/%d: %w", chatID, member, ErrNotFound)
	}
	if err != nil {
		return SwipeRecord{}, fmt.Errorf("storage: get swipe %d/%d: %w", chatID, member, err)
	}
	return r, nil
}

// ListSwipes returns every persisted swipe state for a chat.
func (m *Manager) ListSwipes(ctx context.Context, chatID int64) ([]SwipeRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT member, variants, selected, anchor_turn_id, dirty, updated_at
		 FROM swipe ORDER BY member`)
	if err != nil {
		return nil, fmt.Errorf("storage: list swipes %d: %w", chatID, err)
	}
	defer func() { _ = rows.Close() }()
	out := []SwipeRecord{}
	for rows.Next() {
		r, err := swipeFromRow(rows.Scan)
		if err != nil {
			return nil, fmt.Errorf("storage: scan swipe %d: %w", chatID, err)
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// PutSwipe upserts one member's swipe state.
func (m *Manager) PutSwipe(ctx context.Context, chatID int64, r SwipeRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	dirty := 0
	if r.Dirty {
		dirty = 1
	}
	_, err = db.ExecContext(ctx,
		`INSERT INTO swipe (member, variants, selected, anchor_turn_id, dirty, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(member) DO UPDATE SET
		   variants=excluded.variants, selected=excluded.selected,
		   anchor_turn_id=excluded.anchor_turn_id, dirty=excluded.dirty,
		   updated_at=excluded.updated_at`,
		r.Member, r.Variants, r.Selected, r.AnchorID, dirty, r.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("storage: put swipe %d/%d: %w", chatID, r.Member, err)
	}
	return nil
}

// DeleteSwipe removes one member's swipe state.
func (m *Manager) DeleteSwipe(ctx context.Context, chatID, member int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM swipe WHERE member = ?`, member); err != nil {
		return fmt.Errorf("storage: delete swipe %d/%d: %w", chatID, member, err)
	}
	return nil
}

// DeleteAllSwipes clears every member's swipe state for a chat.
func (m *Manager) DeleteAllSwipes(ctx context.Context, chatID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM swipe`); err != nil {
		return fmt.Errorf("storage: delete swipes %d: %w", chatID, err)
	}
	return nil
}

// NextPartyID reserves a monotonic party member id for this chat.
func (m *Manager) NextPartyID(ctx context.Context, chatID int64) (int64, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return 0, err
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("storage: party id begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	var maxID int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(id), 0) FROM party`).Scan(&maxID); err != nil {
		return 0, fmt.Errorf("storage: party max id: %w", err)
	}
	var raw sql.NullString
	err = tx.QueryRowContext(ctx,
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
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO universe_settings (type, key, value) VALUES ('config', 'party.next_id', ?)
		 ON CONFLICT(type, key) DO UPDATE SET value=excluded.value`,
		strconv.FormatInt(next+1, 10),
	); err != nil {
		return 0, fmt.Errorf("storage: reserve party id: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("storage: party id commit: %w", err)
	}
	return next, nil
}
