// Package quickreply owns profile quick-reply snippets in the quick_reply
// table: ordered named text with an optional case-insensitively unique slash
// shortcut and the chat style it is offered in. It is the sole writer of that table.
package quickreply

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/storage"
)

const kindName = "quick_reply"

// QuickReply is one stored reusable snippet.
type QuickReply struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Shortcut    string `json:"shortcut"`
	Text        string `json:"text"`
	Category    string `json:"category"`
	// Scope names the chat style the reply is offered in; empty is any.
	Scope     []string `json:"scope"`
	Position  float64  `json:"position"`
	CreatedBy string   `json:"created_by"`
	Version   string   `json:"version"`
	Tags      []string `json:"tags"`
	CreatedAt int64    `json:"created_at"`
	UpdatedAt int64    `json:"updated_at"`
	Revision  int64    `json:"revision"`
}

// Input is the create/update surface for a quick reply.
type Input struct {
	Name      string   `json:"name"`
	Text      string   `json:"text"`
	Shortcut  string   `json:"shortcut,omitempty"`
	Category  string   `json:"category,omitempty"`
	Scope     []string `json:"scope,omitempty"`
	CreatedBy string   `json:"created_by,omitempty"`
	Version   string   `json:"version,omitempty"`
	Tags      []string `json:"tags,omitempty"`
}

const quickReplyColumns = `id, name, display_name, shortcut, text, category, scope_json, position, created_by, version, tags_json, created_at, updated_at, revision`

// Hooks are optional semantic validators wired at integration.
type Hooks struct {
	// ValidateShortcut validates a normalized /shortcut (non-empty). Space
	// wiring passes the shared command registry's ValidateShortcut so custom
	// commands collide with quick-reply shortcuts.
	ValidateShortcut func(string) error
}

func (h Hooks) validateShortcut(shortcut string) error {
	return h.ValidateShortcut(shortcut)
}

// Manager owns quick replies in the profile quick_reply table.
type Manager struct {
	db     *storage.DB
	clock  func() time.Time
	hooks  Hooks
	notify func(kind, id string)
}

// New creates a quick reply manager over db. A nil ValidateShortcut hook
// defaults to a built-in command registry's ValidateShortcut so reserved
// built-in names are always rejected.
func New(db *storage.DB, clock func() time.Time, hooks Hooks) *Manager {
	if clock == nil {
		clock = time.Now
	}
	if hooks.ValidateShortcut == nil {
		registry := commands.NewRegistry()
		hooks.ValidateShortcut = registry.ValidateShortcut
	}
	return &Manager{db: db, clock: clock, hooks: hooks}
}

// SetNotifier installs a post-commit change callback (kind, id).
func (m *Manager) SetNotifier(fn func(kind, id string)) { m.notify = fn }

// PublishChange emits a post-commit library change notification.
func (m *Manager) PublishChange(id string) {
	if m.notify != nil && id != "" {
		m.notify(kindName, id)
	}
}

// ResetTx deletes every quick reply owned by the manager inside tx.
func (m *Manager) ResetTx(ctx context.Context, tx storage.Tx) error {
	_, err := tx.Exec(ctx, `DELETE FROM quick_reply`)
	return err
}

func (m *Manager) prepareFields(in Input) (Input, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return Input{}, apperr.Validation("quick reply name is required", "name")
	}
	if err := identity.ValidateDisplay(identity.DisplayName(in.Name)); err != nil {
		return Input{}, err
	}
	in.CreatedBy = strings.TrimSpace(in.CreatedBy)
	version, err := identity.NormalizeVersion(in.Version)
	if err != nil {
		return Input{}, err
	}
	in.Version = version
	in.Tags = library.CleanTags(in.Tags)
	in.Text = strings.TrimSpace(in.Text)
	if in.Text == "" {
		return Input{}, apperr.Validation("quick reply text is required", "text")
	}
	in.Category = strings.TrimSpace(in.Category)
	if in.Scope, err = promptscope.NormalizeStyles(in.Scope); err != nil {
		return Input{}, err
	}
	in.Shortcut = strings.TrimSpace(in.Shortcut)
	if in.Shortcut != "" {
		if !strings.HasPrefix(in.Shortcut, "/") {
			in.Shortcut = "/" + in.Shortcut
		}
		in.Shortcut = strings.ToLower(in.Shortcut)
		if err := m.hooks.validateShortcut(in.Shortcut); err != nil {
			return Input{}, err
		}
	}
	return in, nil
}

// List returns quick replies ordered by position then name.
func (m *Manager) List(ctx context.Context) ([]QuickReply, error) {
	var out []QuickReply
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.listTx(ctx, tx)
		return err
	})
	return out, err
}

func scanQuickReply(row storage.Row) (QuickReply, error) {
	var (
		q                   QuickReply
		scopeJSON, tagsJSON string
	)
	if err := row.Scan(&q.ID, &q.Name, &q.DisplayName, &q.Shortcut, &q.Text, &q.Category, &scopeJSON, &q.Position,
		&q.CreatedBy, &q.Version, &tagsJSON, &q.CreatedAt, &q.UpdatedAt, &q.Revision); err != nil {
		return QuickReply{}, err
	}
	if err := json.Unmarshal([]byte(scopeJSON), &q.Scope); err != nil {
		return QuickReply{}, apperr.Internal(fmt.Errorf("quick reply scope: %w", err))
	}
	if strings.TrimSpace(tagsJSON) != "" {
		if err := json.Unmarshal([]byte(tagsJSON), &q.Tags); err != nil {
			return QuickReply{}, apperr.Internal(fmt.Errorf("quick reply tags: %w", err))
		}
	}
	if q.Tags == nil {
		q.Tags = []string{}
	}
	return q, nil
}

func (m *Manager) listTx(ctx context.Context, tx storage.Tx) ([]QuickReply, error) {
	rows, err := tx.Query(ctx, `SELECT `+quickReplyColumns+`
		FROM quick_reply ORDER BY position, name, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []QuickReply{}
	for rows.Next() {
		q, err := scanQuickReply(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, q)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// Get returns one quick reply by id.
func (m *Manager) Get(ctx context.Context, id string) (QuickReply, error) {
	var out QuickReply
	err := m.db.Read(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.getTx(ctx, tx, id)
		return err
	})
	return out, err
}

// GetTx returns one quick reply by id inside tx.
func (m *Manager) GetTx(ctx context.Context, tx storage.Tx, id string) (QuickReply, error) {
	return m.getTx(ctx, tx, id)
}

func (m *Manager) getTx(ctx context.Context, tx storage.Tx, id string) (QuickReply, error) {
	q, err := scanQuickReply(tx.QueryRow(ctx, `SELECT `+quickReplyColumns+`
		FROM quick_reply WHERE id = ?`, strings.TrimSpace(id)))
	if errors.Is(err, storage.ErrNoRows) {
		return QuickReply{}, apperr.NotFound("quick reply not found")
	}
	return q, err
}

func (m *Manager) getByNameTx(ctx context.Context, tx storage.Tx, name string) (QuickReply, error) {
	q, err := scanQuickReply(tx.QueryRow(ctx, `SELECT `+quickReplyColumns+`
		FROM quick_reply WHERE name = ?`, name))
	if errors.Is(err, storage.ErrNoRows) {
		return QuickReply{}, apperr.NotFound("quick reply not found")
	}
	return q, err
}

func (m *Manager) findByShortcutTx(ctx context.Context, tx storage.Tx, shortcut, excludeID string) (QuickReply, error) {
	q, err := scanQuickReply(tx.QueryRow(ctx, `SELECT `+quickReplyColumns+`
		FROM quick_reply WHERE shortcut <> '' AND lower(shortcut) = lower(?) AND id <> ?`, shortcut, excludeID))
	if errors.Is(err, storage.ErrNoRows) {
		return QuickReply{}, apperr.NotFound("quick reply not found")
	}
	return q, err
}

// Create inserts a new quick reply appended to the end of the list.
func (m *Manager) Create(ctx context.Context, in Input) (QuickReply, error) {
	var out QuickReply
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.CreateTx(ctx, tx, in)
		return err
	})
	if err != nil {
		return QuickReply{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// Duplicate appends a copy of one quick reply. The copy takes the next free
// name slot and no shortcut, because shortcuts are unique.
func (m *Manager) Duplicate(ctx context.Context, id string) (QuickReply, error) {
	var out QuickReply
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		src, err := m.getTx(ctx, tx, id)
		if err != nil {
			return err
		}
		out, err = m.CreateTx(ctx, tx, Input{
			Name: src.DisplayName, Text: src.Text, Category: src.Category, Scope: src.Scope,
			CreatedBy: src.CreatedBy, Version: src.Version, Tags: src.Tags,
		})
		return err
	})
	if err != nil {
		return QuickReply{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// CreateTx inserts a new quick reply inside tx; the name is a display name
// stamped with today's code and duplicate names allocate the next free slot.
func (m *Manager) CreateTx(ctx context.Context, tx storage.Tx, in Input) (QuickReply, error) {
	display := strings.TrimSpace(in.Name)
	if err := identity.ValidateDisplay(display); err != nil {
		return QuickReply{}, err
	}
	code := identity.Prefix(m.clock())
	taken := func(candidate string) bool {
		_, err := m.getByNameTx(ctx, tx, candidate)
		return err == nil
	}
	canonical, err := identity.Allocate(code, display, taken)
	if err != nil {
		return QuickReply{}, err
	}
	prepared, err := m.prepareFields(in)
	if err != nil {
		return QuickReply{}, err
	}
	prepared.Name = canonical
	if prepared.Shortcut != "" {
		if existing, err := m.findByShortcutTx(ctx, tx, prepared.Shortcut, ""); err == nil {
			return QuickReply{}, apperr.Conflict(fmt.Sprintf("quick reply shortcut %q is already used by %q", prepared.Shortcut, existing.DisplayName), existing)
		} else if !apperr.Is(err, apperr.CodeNotFound) {
			return QuickReply{}, err
		}
	}
	var maxPos float64
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), -1) FROM quick_reply`).Scan(&maxPos); err != nil {
		return QuickReply{}, err
	}
	now := m.clock().UnixMilli()
	q := QuickReply{
		ID: library.NewID(), Name: prepared.Name, DisplayName: identity.DisplayName(prepared.Name),
		Shortcut: prepared.Shortcut, Text: prepared.Text,
		Category: prepared.Category, Scope: prepared.Scope, Position: maxPos + 1,
		CreatedBy: prepared.CreatedBy, Version: prepared.Version, Tags: prepared.Tags,
		CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	if q.Tags == nil {
		q.Tags = []string{}
	}
	return m.insertTx(ctx, tx, q)
}

func (m *Manager) insertTx(ctx context.Context, tx storage.Tx, q QuickReply) (QuickReply, error) {
	scopeJSON, tagsJSON, err := listColumns(q)
	if err != nil {
		return QuickReply{}, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO quick_reply
		(id, name, display_name, shortcut, text, category, scope_json, position, created_by, version, tags_json, created_at, updated_at, revision)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		q.ID, q.Name, q.DisplayName, q.Shortcut, q.Text, q.Category, scopeJSON, q.Position,
		q.CreatedBy, q.Version, tagsJSON, q.CreatedAt, q.UpdatedAt, q.Revision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return QuickReply{}, m.constraintConflict(ctx, tx, q, "")
		}
		return QuickReply{}, err
	}
	return q, nil
}

// listColumns encodes the lists of q as they are stored.
func listColumns(q QuickReply) (scope, tags string, err error) {
	scopeJSON, err := json.Marshal(q.Scope)
	if err != nil {
		return "", "", apperr.Internal(err)
	}
	tagsJSON, err := json.Marshal(q.Tags)
	if err != nil {
		return "", "", apperr.Internal(err)
	}
	return string(scopeJSON), string(tagsJSON), nil
}

func (m *Manager) constraintConflict(ctx context.Context, tx storage.Tx, candidate QuickReply, selfID string) error {
	if current, err := m.getByNameTx(ctx, tx, candidate.Name); err == nil && current.ID != selfID {
		return apperr.Conflict(fmt.Sprintf("quick reply %q already exists", candidate.Name), current)
	}
	if candidate.Shortcut != "" {
		if current, err := m.findByShortcutTx(ctx, tx, candidate.Shortcut, selfID); err == nil {
			return apperr.Conflict(fmt.Sprintf("quick reply shortcut %q is already in use", candidate.Shortcut), current)
		}
	}
	return apperr.Conflict("quick reply conflict", nil)
}

// Update replaces a quick reply by id with CAS on expectedRevision; position
// is preserved.
func (m *Manager) Update(ctx context.Context, id string, expectedRevision int64, in Input) (QuickReply, error) {
	var out QuickReply
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, err = m.UpdateTx(ctx, tx, id, expectedRevision, in)
		return err
	})
	if err != nil {
		return QuickReply{}, err
	}
	m.PublishChange(out.ID)
	return out, nil
}

// UpdateTx replaces a quick reply inside tx.
func (m *Manager) UpdateTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64, in Input) (QuickReply, error) {
	current, err := m.getTx(ctx, tx, id)
	if err != nil {
		return QuickReply{}, err
	}
	if current.Revision != expectedRevision {
		return QuickReply{}, apperr.Conflict("quick reply revision conflict", current)
	}
	display, err := identity.UpdateDisplay(current.Name, in.Name)
	if err != nil {
		return QuickReply{}, err
	}
	code := identity.KeepCode(identity.CodeOf(current.Name), m.clock())
	canonical := identity.Canonical(code, display)
	prepared, err := m.prepareFields(in)
	if err != nil {
		return QuickReply{}, err
	}
	prepared.Name = canonical
	if prepared.Name != current.Name {
		if other, gerr := m.getByNameTx(ctx, tx, prepared.Name); gerr == nil && other.ID != current.ID {
			return QuickReply{}, apperr.Conflict(fmt.Sprintf("quick reply %q already exists", prepared.Name), other)
		} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
			return QuickReply{}, gerr
		}
	}
	if prepared.Shortcut != "" {
		if other, gerr := m.findByShortcutTx(ctx, tx, prepared.Shortcut, current.ID); gerr == nil {
			return QuickReply{}, apperr.Conflict(fmt.Sprintf("quick reply shortcut %q is already used by %q", prepared.Shortcut, other.Name), other)
		} else if gerr != nil && !apperr.Is(gerr, apperr.CodeNotFound) {
			return QuickReply{}, gerr
		}
	}
	now := m.clock().UnixMilli()
	updated := current
	updated.Name, updated.DisplayName = prepared.Name, identity.DisplayName(prepared.Name)
	updated.Shortcut, updated.Text, updated.Category = prepared.Shortcut, prepared.Text, prepared.Category
	updated.Scope = prepared.Scope
	updated.CreatedBy, updated.Version, updated.Tags = prepared.CreatedBy, prepared.Version, prepared.Tags
	if updated.Tags == nil {
		updated.Tags = []string{}
	}
	updated.UpdatedAt, updated.Revision = now, current.Revision+1
	scopeJSON, tagsJSON, err := listColumns(updated)
	if err != nil {
		return QuickReply{}, err
	}
	matched, err := storage.ExecCAS(ctx, tx, `UPDATE quick_reply SET name = ?, display_name = ?, shortcut = ?, text = ?, category = ?, scope_json = ?,
		created_by = ?, version = ?, tags_json = ?, updated_at = ?, revision = ?
		WHERE id = ? AND revision = ?`,
		updated.Name, updated.DisplayName, updated.Shortcut, updated.Text, updated.Category, scopeJSON,
		updated.CreatedBy, updated.Version, tagsJSON, updated.UpdatedAt, updated.Revision, updated.ID, expectedRevision)
	if err != nil {
		if errors.Is(err, storage.ErrConstraint) {
			return QuickReply{}, m.constraintConflict(ctx, tx, updated, current.ID)
		}
		return QuickReply{}, err
	}
	if !matched {
		fresh, gerr := m.getTx(ctx, tx, current.ID)
		if gerr != nil {
			return QuickReply{}, gerr
		}
		return QuickReply{}, apperr.Conflict("quick reply revision conflict", fresh)
	}
	return updated, nil
}

// Delete removes a quick reply by id with CAS on expectedRevision.
func (m *Manager) Delete(ctx context.Context, id string, expectedRevision int64) error {
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		return m.DeleteTx(ctx, tx, id, expectedRevision)
	})
	if err != nil {
		return err
	}
	m.PublishChange(strings.TrimSpace(id))
	return nil
}

// DeleteTx removes a quick reply inside tx.
func (m *Manager) DeleteTx(ctx context.Context, tx storage.Tx, id string, expectedRevision int64) error {
	current, err := m.getTx(ctx, tx, id)
	if err != nil {
		return err
	}
	if current.Revision != expectedRevision {
		return apperr.Conflict("quick reply revision conflict", current)
	}
	matched, err := storage.ExecCAS(ctx, tx, `DELETE FROM quick_reply WHERE id = ? AND revision = ?`, current.ID, expectedRevision)
	if err != nil {
		return err
	}
	if !matched {
		fresh, gerr := m.getTx(ctx, tx, current.ID)
		if gerr != nil {
			return gerr
		}
		return apperr.Conflict("quick reply revision conflict", fresh)
	}
	return nil
}

// Reorder applies ids order: listed ids first in order (unknown/duplicate ids
// ignored), unlisted entries keep their relative order after.
func (m *Manager) Reorder(ctx context.Context, ids []string) ([]QuickReply, error) {
	var (
		out     []QuickReply
		changed []string
	)
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		var err error
		out, changed, err = m.reorderTx(ctx, tx, ids)
		return err
	})
	if err != nil {
		return nil, err
	}
	for _, id := range changed {
		m.PublishChange(id)
	}
	return out, nil
}

func (m *Manager) reorderTx(ctx context.Context, tx storage.Tx, ids []string) ([]QuickReply, []string, error) {
	list, err := m.listTx(ctx, tx)
	if err != nil {
		return nil, nil, err
	}
	known := make(map[string]bool, len(list))
	for _, item := range list {
		known[item.ID] = true
	}
	ordered := make([]string, 0, len(list))
	seen := make(map[string]bool, len(list))
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if !known[id] || seen[id] {
			continue
		}
		seen[id] = true
		ordered = append(ordered, id)
	}
	for _, item := range list {
		if !seen[item.ID] {
			ordered = append(ordered, item.ID)
		}
	}
	byID := make(map[string]QuickReply, len(list))
	for _, item := range list {
		byID[item.ID] = item
	}
	now := m.clock().UnixMilli()
	changed := []string{}
	for i, id := range ordered {
		if byID[id].Position == float64(i) {
			continue
		}
		changed = append(changed, id)
		if _, err := tx.Exec(ctx, `UPDATE quick_reply SET position = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`,
			float64(i), now, id); err != nil {
			return nil, nil, err
		}
	}
	fresh, err := m.listTx(ctx, tx)
	if err != nil {
		return nil, nil, err
	}
	return fresh, changed, nil
}
