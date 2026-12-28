package quickreply

import (
	"context"
	"slices"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/identity"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/storage"
)

// ListTx returns quick replies in list order inside tx.
func (m *Manager) ListTx(ctx context.Context, tx storage.Tx) ([]QuickReply, error) {
	return m.listTx(ctx, tx)
}

// Portable is the bundle form of a stored quick reply.
func (q QuickReply) Portable() Input {
	return Input{
		Name: q.Name, Text: q.Text, Shortcut: q.Shortcut, Category: q.Category, Scope: q.Scope,
		CreatedBy: q.CreatedBy, Version: q.Version, Tags: q.Tags,
	}
}

// PrepareImport validates an imported quick reply. A name without a date code
// gets today's.
func (m *Manager) PrepareImport(in Input) (Input, error) {
	out, err := m.prepareFields(in)
	if err != nil {
		return Input{}, err
	}
	if !identity.HasPrefix(out.Name) {
		out.Name = identity.Canonical(identity.Prefix(m.clock()), out.Name)
	}
	return out, nil
}

// SameContent reports whether a prepared import matches a stored entry under
// the stored name. A shortcut the import would lose to another entry is not a
// difference the caller can apply, so callers blank it first.
func (q QuickReply) SameContent(in Input) bool {
	return q.Text == in.Text && q.Shortcut == in.Shortcut && q.Category == in.Category &&
		slices.Equal(q.Scope, in.Scope) &&
		q.CreatedBy == in.CreatedBy && q.Version == in.Version && slices.Equal(q.Tags, library.CleanTags(in.Tags))
}

// ShortcutOwnerTx returns the display name of the other entry holding shortcut,
// or "" when it is free.
func (m *Manager) ShortcutOwnerTx(ctx context.Context, tx storage.Tx, shortcut, excludeID string) (string, error) {
	if shortcut == "" {
		return "", nil
	}
	other, err := m.findByShortcutTx(ctx, tx, shortcut, excludeID)
	if apperr.Is(err, apperr.CodeNotFound) {
		return "", nil
	}
	return other.DisplayName, err
}

// CreateNamedTx appends a prepared import under its canonical name.
func (m *Manager) CreateNamedTx(ctx context.Context, tx storage.Tx, in Input) (QuickReply, error) {
	return m.CreateWithIDTx(ctx, tx, library.NewID(), in)
}

// CreateWithIDTx is CreateNamedTx for a shipped quick reply, which keeps the
// same id in every profile.
func (m *Manager) CreateWithIDTx(ctx context.Context, tx storage.Tx, id string, in Input) (QuickReply, error) {
	var maxPos float64
	if err := tx.QueryRow(ctx, `SELECT COALESCE(MAX(position), -1) FROM quick_reply`).Scan(&maxPos); err != nil {
		return QuickReply{}, err
	}
	now := m.clock().UnixMilli()
	q := QuickReply{
		ID: id, Name: strings.TrimSpace(in.Name), DisplayName: identity.DisplayName(in.Name),
		Shortcut: in.Shortcut, Text: in.Text, Category: in.Category, Scope: in.Scope, Position: maxPos + 1,
		CreatedBy: in.CreatedBy, Version: in.Version, Tags: library.CleanTags(in.Tags),
		CreatedAt: now, UpdatedAt: now, Revision: 1,
	}
	return m.insertTx(ctx, tx, q)
}
