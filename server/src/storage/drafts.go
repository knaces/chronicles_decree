// Turn-group and turn-draft storage: transient current-turn generations.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// TurnGroupRecord is one transient generation group.
type TurnGroupRecord struct {
	GroupID      string
	AnchorTurnID int64
	State        string
	AutoCommitAt int64
	CreatedAt    int64
	UpdatedAt    int64
}

// TurnDraftRecord is one transient message slot in a group.
type TurnDraftRecord struct {
	DraftKey      string
	GroupID       string
	Slot          string
	TargetTurnID  int64
	Position      float64
	AnchorTurnID  int64
	Variants      string
	Selected      int
	Dirty         bool
	Stale         bool
	CanRegenerate bool
	AutoCommitAt  int64
	Meta          TurnMeta
	UpdatedAt     int64
}

func (m *Manager) CreateTurnGroup(ctx context.Context, chatID int64, g TurnGroupRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx,
		`INSERT INTO turn_group (group_id, anchor_turn_id, state, auto_commit_at, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(group_id) DO UPDATE SET
		   anchor_turn_id=excluded.anchor_turn_id, state=excluded.state,
		   auto_commit_at=excluded.auto_commit_at, updated_at=excluded.updated_at`,
		g.GroupID, g.AnchorTurnID, g.State, g.AutoCommitAt, g.CreatedAt, g.UpdatedAt)
	if err != nil {
		return fmt.Errorf("storage: create turn group: %w", err)
	}
	return nil
}

func (m *Manager) UpdateTurnGroup(ctx context.Context, chatID int64, g TurnGroupRecord) error {
	return m.CreateTurnGroup(ctx, chatID, g)
}

func (m *Manager) GetTurnGroup(ctx context.Context, chatID int64, groupID string) (TurnGroupRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return TurnGroupRecord{}, err
	}
	var g TurnGroupRecord
	err = db.QueryRowContext(ctx,
		`SELECT group_id, anchor_turn_id, state, auto_commit_at, created_at, updated_at
		 FROM turn_group WHERE group_id = ?`, groupID).
		Scan(&g.GroupID, &g.AnchorTurnID, &g.State, &g.AutoCommitAt, &g.CreatedAt, &g.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return TurnGroupRecord{}, fmt.Errorf("storage: turn group %s: %w", groupID, ErrNotFound)
	}
	if err != nil {
		return TurnGroupRecord{}, fmt.Errorf("storage: get turn group: %w", err)
	}
	return g, nil
}

func (m *Manager) ListTurnGroups(ctx context.Context, chatID int64) ([]TurnGroupRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT group_id, anchor_turn_id, state, auto_commit_at, created_at, updated_at
		 FROM turn_group ORDER BY created_at, group_id`)
	if err != nil {
		return nil, fmt.Errorf("storage: list turn groups: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []TurnGroupRecord{}
	for rows.Next() {
		var g TurnGroupRecord
		if err := rows.Scan(&g.GroupID, &g.AnchorTurnID, &g.State, &g.AutoCommitAt, &g.CreatedAt, &g.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (m *Manager) DeleteTurnGroup(ctx context.Context, chatID int64, groupID string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM turn_draft WHERE group_id = ?`, groupID); err != nil {
		return fmt.Errorf("storage: delete drafts: %w", err)
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM turn_group WHERE group_id = ?`, groupID); err != nil {
		return fmt.Errorf("storage: delete group: %w", err)
	}
	return nil
}

func (m *Manager) PutTurnDraft(ctx context.Context, chatID int64, d TurnDraftRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	dirty, stale, can := 0, 0, 0
	if d.Dirty {
		dirty = 1
	}
	if d.Stale {
		stale = 1
	}
	if d.CanRegenerate {
		can = 1
	}
	_, err = db.ExecContext(ctx,
		`INSERT INTO turn_draft
		 (draft_key, group_id, slot, target_turn_id, position, anchor_turn_id,
		  variants, selected, dirty, stale, can_regenerate, auto_commit_at, meta, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(draft_key) DO UPDATE SET
		   group_id=excluded.group_id, slot=excluded.slot, target_turn_id=excluded.target_turn_id,
		   position=excluded.position, anchor_turn_id=excluded.anchor_turn_id,
		   variants=excluded.variants, selected=excluded.selected, dirty=excluded.dirty,
		   stale=excluded.stale, can_regenerate=excluded.can_regenerate,
		   auto_commit_at=excluded.auto_commit_at, meta=excluded.meta, updated_at=excluded.updated_at`,
		d.DraftKey, d.GroupID, d.Slot, d.TargetTurnID, d.Position, d.AnchorTurnID,
		d.Variants, d.Selected, dirty, stale, can, d.AutoCommitAt, EncodeTurnMeta(d.Meta), d.UpdatedAt)
	if err != nil {
		return fmt.Errorf("storage: put turn draft: %w", err)
	}
	return nil
}

func scanTurnDraft(scan func(...any) error) (TurnDraftRecord, error) {
	var d TurnDraftRecord
	var dirty, stale, can int
	var meta string
	if err := scan(&d.DraftKey, &d.GroupID, &d.Slot, &d.TargetTurnID, &d.Position,
		&d.AnchorTurnID, &d.Variants, &d.Selected, &dirty, &stale, &can,
		&d.AutoCommitAt, &meta, &d.UpdatedAt); err != nil {
		return TurnDraftRecord{}, err
	}
	d.Dirty = dirty != 0
	d.Stale = stale != 0
	d.CanRegenerate = can != 0
	d.Meta = DecodeTurnMeta(meta)
	return d, nil
}

func (m *Manager) GetTurnDraft(ctx context.Context, chatID int64, key string) (TurnDraftRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return TurnDraftRecord{}, err
	}
	row := db.QueryRowContext(ctx,
		`SELECT draft_key, group_id, slot, target_turn_id, position, anchor_turn_id,
		        variants, selected, dirty, stale, can_regenerate, auto_commit_at, meta, updated_at
		 FROM turn_draft WHERE draft_key = ?`, key)
	d, err := scanTurnDraft(row.Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return TurnDraftRecord{}, fmt.Errorf("storage: turn draft %s: %w", key, ErrNotFound)
	}
	if err != nil {
		return TurnDraftRecord{}, fmt.Errorf("storage: get turn draft: %w", err)
	}
	return d, nil
}

func (m *Manager) ListTurnDrafts(ctx context.Context, chatID int64) ([]TurnDraftRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT draft_key, group_id, slot, target_turn_id, position, anchor_turn_id,
		        variants, selected, dirty, stale, can_regenerate, auto_commit_at, meta, updated_at
		 FROM turn_draft ORDER BY group_id, position, slot`)
	if err != nil {
		return nil, fmt.Errorf("storage: list turn drafts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []TurnDraftRecord{}
	for rows.Next() {
		d, err := scanTurnDraft(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (m *Manager) ListTurnDraftsByGroup(ctx context.Context, chatID int64, groupID string) ([]TurnDraftRecord, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	rows, err := db.QueryContext(ctx,
		`SELECT draft_key, group_id, slot, target_turn_id, position, anchor_turn_id,
		        variants, selected, dirty, stale, can_regenerate, auto_commit_at, meta, updated_at
		 FROM turn_draft WHERE group_id = ? ORDER BY position, slot`, groupID)
	if err != nil {
		return nil, fmt.Errorf("storage: list group drafts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []TurnDraftRecord{}
	for rows.Next() {
		d, err := scanTurnDraft(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (m *Manager) DeleteTurnDraft(ctx context.Context, chatID int64, key string) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM turn_draft WHERE draft_key = ?`, key); err != nil {
		return fmt.Errorf("storage: delete turn draft: %w", err)
	}
	return nil
}

func (m *Manager) DeleteAllTurnDrafts(ctx context.Context, chatID int64) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM turn_draft`); err != nil {
		return err
	}
	if _, err := db.ExecContext(ctx, `DELETE FROM turn_group`); err != nil {
		return err
	}
	return nil
}
