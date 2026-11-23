// Turn-group and turn-draft storage: transient current-turn generations.
package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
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
	Pending       bool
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
	return upsertTurnGroup(ctx, db, g)
}

// upsertTurnGroup writes one group row through any execer.
func upsertTurnGroup(ctx context.Context, ex execer, g TurnGroupRecord) error {
	_, err := ex.ExecContext(ctx,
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
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: delete group begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_draft WHERE group_id = ?`, groupID); err != nil {
		return fmt.Errorf("storage: delete drafts: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_group WHERE group_id = ?`, groupID); err != nil {
		return fmt.Errorf("storage: delete group: %w", err)
	}
	return tx.Commit()
}

func (m *Manager) PutTurnDraft(ctx context.Context, chatID int64, d TurnDraftRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	return putTurnDraft(ctx, db, d)
}

// putTurnDraft upserts one draft row through any execer.
func putTurnDraft(ctx context.Context, ex execer, d TurnDraftRecord) error {
	dirty, stale, can := 0, 0, 0
	if d.Dirty {
		dirty = 1
	}
	if d.Stale {
		stale = 1
	}
	pending := 0
	if d.Pending {
		pending = 1
	}
	if d.CanRegenerate {
		can = 1
	}
	_, err := ex.ExecContext(ctx,
		`INSERT INTO turn_draft
		 (draft_key, group_id, slot, target_turn_id, position, anchor_turn_id,
		  variants, selected, dirty, stale, pending, can_regenerate, auto_commit_at, meta, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(draft_key) DO UPDATE SET
		   group_id=excluded.group_id, slot=excluded.slot, target_turn_id=excluded.target_turn_id,
		   position=excluded.position, anchor_turn_id=excluded.anchor_turn_id,
		   variants=excluded.variants, selected=excluded.selected, dirty=excluded.dirty,
		   stale=excluded.stale, pending=excluded.pending, can_regenerate=excluded.can_regenerate,
		   auto_commit_at=excluded.auto_commit_at, meta=excluded.meta, updated_at=excluded.updated_at`,
		d.DraftKey, d.GroupID, d.Slot, d.TargetTurnID, d.Position, d.AnchorTurnID,
		d.Variants, d.Selected, dirty, stale, pending, can, d.AutoCommitAt, EncodeTurnMeta(d.Meta), d.UpdatedAt)
	if err != nil {
		return fmt.Errorf("storage: put turn draft: %w", err)
	}
	return nil
}

// ReopenGroup turns a committed group back into a transient one in a single
// transaction: the group row is upserted, the committed turns are removed,
// stale drafts for the group are cleared, and the new draft rows are written.
// A failure therefore cannot lose a reply while leaving a half-built group.
func (m *Manager) ReopenGroup(ctx context.Context, chatID int64, g TurnGroupRecord, removeTurnIDs []int64, drafts []TurnDraftRecord) error {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: reopen group begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	if err := upsertTurnGroup(ctx, tx, g); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_draft WHERE group_id = ?`, g.GroupID); err != nil {
		return fmt.Errorf("storage: reopen group clear drafts: %w", err)
	}
	if len(removeTurnIDs) > 0 {
		if err := reanchorImagesForTurnsTx(ctx, tx, removeTurnIDs); err != nil {
			return err
		}
		const chunk = 400
		for start := 0; start < len(removeTurnIDs); start += chunk {
			end := start + chunk
			if end > len(removeTurnIDs) {
				end = len(removeTurnIDs)
			}
			part := removeTurnIDs[start:end]
			placeholders := strings.TrimSuffix(strings.Repeat("?,", len(part)), ",")
			args := make([]any, 0, len(part))
			for _, id := range part {
				args = append(args, id)
			}
			if _, err := tx.ExecContext(ctx,
				`DELETE FROM chatlog WHERE id IN (`+placeholders+`)`, args...); err != nil {
				return fmt.Errorf("storage: reopen group remove turns: %w", err)
			}
		}
	}
	for _, d := range drafts {
		if err := putTurnDraft(ctx, tx, d); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("storage: reopen group commit: %w", err)
	}
	return nil
}

// CommittedTurn is one selected draft variant ready to become history.
// DraftKey links a later turn's reply-to-draft anchors to this insert.
type CommittedTurn struct {
	DraftKey string
	Role     string
	Member   *int64
	Text     string
	Summary  string
	Origin   string
	Position float64
	Meta     TurnMeta
}

// CommitTurnGroup inserts every selected turn and deletes the group's draft
// rows in one transaction. A failure leaves the group open and history
// unchanged, so a retry cannot duplicate replies. Reply-to-draft keys resolve
// to the ids of earlier turns in the same batch.
func (m *Manager) CommitTurnGroup(ctx context.Context, chatID int64, groupID string, turns []CommittedTurn) ([]ChatTurn, error) {
	db, err := m.Chat(ctx, chatID)
	if err != nil {
		return nil, err
	}
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return nil, fmt.Errorf("storage: commit group begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op

	committed := make(map[string]int64, len(turns))
	out := make([]ChatTurn, 0, len(turns))
	for _, t := range turns {
		meta := t.Meta
		for _, key := range meta.ReplyToDraftKeys {
			if id, ok := committed[key]; ok {
				meta.ReplyToTurnIDs = append(meta.ReplyToTurnIDs, id)
			}
		}
		meta.ReplyToDraftKeys = nil
		id, err := insertChatTurnAtTx(ctx, tx, t.Role, t.Member, t.Text, t.Summary, t.Origin, t.Position, meta)
		if err != nil {
			return nil, err
		}
		turn, err := chatTurnByIDTx(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		// Images queued while this reply was still a draft moved here with it.
		if t.DraftKey != "" {
			if _, err := tx.ExecContext(ctx,
				`UPDATE image SET anchor_turn_id = ?, draft_key = '' WHERE draft_key = ?`,
				id, t.DraftKey); err != nil {
				return nil, fmt.Errorf("storage: commit group image anchor: %w", err)
			}
		}
		committed[t.DraftKey] = id
		out = append(out, turn)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_draft WHERE group_id = ?`, groupID); err != nil {
		return nil, fmt.Errorf("storage: commit group drafts: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_group WHERE group_id = ?`, groupID); err != nil {
		return nil, fmt.Errorf("storage: commit group row: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("storage: commit group: %w", err)
	}
	return out, nil
}

func scanTurnDraft(scan func(...any) error) (TurnDraftRecord, error) {
	var d TurnDraftRecord
	var dirty, stale, pending, can int
	var meta string
	if err := scan(&d.DraftKey, &d.GroupID, &d.Slot, &d.TargetTurnID, &d.Position,
		&d.AnchorTurnID, &d.Variants, &d.Selected, &dirty, &stale, &pending, &can,
		&d.AutoCommitAt, &meta, &d.UpdatedAt); err != nil {
		return TurnDraftRecord{}, err
	}
	d.Dirty = dirty != 0
	d.Stale = stale != 0
	d.Pending = pending != 0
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
		        variants, selected, dirty, stale, pending, can_regenerate, auto_commit_at, meta, updated_at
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
		        variants, selected, dirty, stale, pending, can_regenerate, auto_commit_at, meta, updated_at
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
		        variants, selected, dirty, stale, pending, can_regenerate, auto_commit_at, meta, updated_at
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
	tx, err := beginWrite(ctx, db)
	if err != nil {
		return fmt.Errorf("storage: delete all drafts begin: %w", err)
	}
	defer tx.Rollback() //nolint:errcheck // rollback-after-commit is a no-op
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_draft`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM turn_group`); err != nil {
		return err
	}
	return tx.Commit()
}
