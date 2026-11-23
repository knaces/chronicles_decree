package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// --- Party roster (membership; definitions live in the character
// system). Every roster mutation notifies the scroll engine, which
// rebuilds the cast list.

// ListParty returns the roster in id order.
func (m *Manager) ListParty(ctx context.Context, chatID int64) ([]storage.PartyMember, error) {
	return m.store.ListPartyMembers(ctx, chatID)
}

// PutPartyMember upserts one roster entry (id 0 = original user).
func (m *Manager) PutPartyMember(ctx context.Context, chatID int64, p storage.PartyMember) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	// Validate first: a rejected mutation must not finalize drafts or cancel
	// queued work.
	if p.ID < 0 {
		return fmt.Errorf("%w: party id must be >= 0", apperr.ErrValidation)
	}
	if p.ID == 0 {
		if p.Persona < 0 {
			return fmt.Errorf("%w: user persona must be >= 0", apperr.ErrValidation)
		}
	} else if p.Persona < 1 {
		return fmt.Errorf("%w: party persona must be > 0", apperr.ErrValidation)
	}
	if err := m.validatePersona(ctx, p.Persona); err != nil {
		return err
	}
	cfg, err := normalizePartyConfig(p.Config)
	if err != nil {
		return err
	}
	p.Config = cfg
	if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
		return err
	}
	m.ClearQueued(chatID)
	if err := m.store.PutPartyMember(ctx, chatID, p); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// DeletePartyMember removes one roster entry, committing any pending
// response for that member first. Row 0 (the user placeholder) is
// removable too; historical turns keep member 0 attribution.
func (m *Manager) DeletePartyMember(ctx context.Context, chatID, memberID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	// Existence is validated before the destructive preparation, so a 404
	// cannot finalize drafts or cancel queued work.
	if _, err := m.store.GetPartyMember(ctx, chatID, memberID); err != nil {
		return err
	}
	if err := m.commitAllDraftGroupsLocked(ctx, chatID); err != nil {
		return err
	}
	m.ClearQueued(chatID)
	if err := m.store.DeletePartyMember(ctx, chatID, memberID); err != nil {
		return err
	}
	if err := m.deleteDraftsForMemberLocked(ctx, chatID, memberID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}
