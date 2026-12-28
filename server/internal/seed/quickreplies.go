package seed

import (
	"context"

	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/storage"
)

const quickRepliesUnitID = "quick_replies"

// SetQuickReplies wires the quick reply manager used by the quick reply seed
// unit. A nil manager disables the unit.
func (m *Manager) SetQuickReplies(qr *quickreply.Manager) { m.quickReplies = qr }

func (m *Manager) quickReplySeeds() []defaults.QuickReplySeed {
	if m.quickReplies == nil {
		return nil
	}
	return m.defaults.QuickReplies().Entries
}

func quickReplyInput(s defaults.QuickReplySeed) quickreply.Input {
	return quickreply.Input{Name: s.Name, Text: s.Text, Scope: s.Scope, CreatedBy: s.CreatedBy, Version: s.Version}
}

func quickReplyPath(id string) string { return quickRepliesUnitID + "." + id }

func quickReplyHash(s defaults.QuickReplySeed) string { return defaults.LeafHash(s.Text) }

// startQuickReplies gives a new profile the shipped quick replies. A profile
// that was seeded before keeps the buttons it has: what is not there is only
// noted as missing, so a deleted one never comes back by itself. It must run
// before the other units, whose provenance ends the profile being new.
func (m *Manager) startQuickReplies(ctx context.Context) ([]string, error) {
	seeds := m.quickReplySeeds()
	if len(seeds) == 0 {
		return nil, nil
	}
	var created []string
	err := m.db.Write(ctx, func(tx storage.Tx) error {
		created = nil
		seeded := false
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM seed_provenance)`).Scan(&seeded); err != nil {
			return err
		}
		known, err := m.loadUnitProvenanceTx(ctx, tx, quickRepliesUnitID)
		if err != nil {
			return err
		}
		now := m.clock().UnixMilli()
		for _, s := range seeds {
			path, status := quickReplyPath(s.ID), "missing"
			if _, ok := known[path]; ok {
				continue
			}
			if !seeded {
				if _, err := m.quickReplies.CreateWithIDTx(ctx, tx, s.ID, quickReplyInput(s)); err != nil {
					return err
				}
				created, status = append(created, s.ID), "seeded"
			}
			if err := m.upsertProvenanceTx(ctx, tx, quickRepliesUnitID, path, status, m.defaults.QuickReplies().Version, quickReplyHash(s), now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	applied := make([]string, len(created))
	for i, id := range created {
		m.quickReplies.PublishChange(id)
		applied[i] = quickReplyPath(id)
	}
	return applied, nil
}

// restoreQuickRepliesTx puts the shipped version of each seed back, at its
// place in the list or at the end when it was deleted.
func (m *Manager) restoreQuickRepliesTx(ctx context.Context, tx storage.Tx, seeds []defaults.QuickReplySeed, now int64) error {
	stored, err := m.quickRepliesByIDTx(ctx, tx)
	if err != nil {
		return err
	}
	for _, s := range seeds {
		if current, ok := stored[s.ID]; ok {
			_, err = m.quickReplies.UpdateTx(ctx, tx, s.ID, current.Revision, quickReplyInput(s))
		} else {
			_, err = m.quickReplies.CreateWithIDTx(ctx, tx, s.ID, quickReplyInput(s))
		}
		if err != nil {
			return err
		}
		if err := m.upsertProvenanceTx(ctx, tx, quickRepliesUnitID, quickReplyPath(s.ID), "seeded", m.defaults.QuickReplies().Version, quickReplyHash(s), now); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) quickRepliesByIDTx(ctx context.Context, tx storage.Tx) (map[string]quickreply.QuickReply, error) {
	list, err := m.quickReplies.ListTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := make(map[string]quickreply.QuickReply, len(list))
	for _, entry := range list {
		out[entry.ID] = entry
	}
	return out, nil
}

func quickReplyStatus(s defaults.QuickReplySeed, stored map[string]quickreply.QuickReply) string {
	entry, ok := stored[s.ID]
	switch {
	case !ok:
		return "missing"
	case entry.Name == s.Name && entry.SameContent(quickReplyInput(s)):
		return "seeded"
	default:
		return "edited"
	}
}
