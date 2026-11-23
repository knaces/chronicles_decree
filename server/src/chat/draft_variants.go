package chat

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// SelectDraftVariant chooses one variant and resets the group timer.
func (m *Manager) SelectDraftVariant(ctx context.Context, chatID int64, key string, index int) (DraftState, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.selectDraftVariantLocked(ctx, chatID, key, index)
}

func (m *Manager) selectDraftVariantLocked(ctx context.Context, chatID int64, key string, index int) (DraftState, error) {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return DraftState{}, err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("%w: draft %s not found", apperr.ErrValidation, key)
	}
	if index < 0 || index >= len(d.variants) {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("%w: draft index %d out of range", apperr.ErrValidation, index)
	}
	previous := d.index
	d.index = index
	d.dirty = true
	var siblings []string
	if previous != index {
		siblings = m.staleSiblingPromptsLocked(chatID, d.groupID, d.key)
	}
	state := d.view()
	m.draftMu.Unlock()
	if err := m.persistDraft(ctx, chatID, key); err != nil {
		return DraftState{}, err
	}
	for _, siblingKey := range siblings {
		if err := m.persistDraft(ctx, chatID, siblingKey); err != nil {
			return DraftState{}, err
		}
	}
	m.armGroupTimer(chatID, state.GroupID)
	return state, nil
}

// staleSiblingPromptsLocked marks every other draft in the same group stale.
// The caller holds draftMu. Party/universe drafts were generated from this
// draft's text, so a text/selection change invalidates their stored prompts.
func (m *Manager) staleSiblingPromptsLocked(chatID int64, groupID, exceptKey string) []string {
	var changedKeys []string
	for _, sibling := range m.drafts[chatID] {
		if sibling.groupID != groupID || sibling.key == exceptKey {
			continue
		}
		changed := false
		for i := range sibling.variants {
			before := sibling.variants[i].Prompt
			sibling.variants[i].Prompt = stalePromptMeta(before)
			if sibling.variants[i].Prompt != before {
				changed = true
			}
		}
		if changed {
			changedKeys = append(changedKeys, sibling.key)
		}
	}
	return changedKeys
}

// UpdateDraftVariant edits one variant text.
func (m *Manager) UpdateDraftVariant(ctx context.Context, chatID int64, key string, index int, text string) (DraftState, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.updateDraftVariantLocked(ctx, chatID, key, index, text)
}

func (m *Manager) updateDraftVariantLocked(ctx context.Context, chatID int64, key string, index int, text string) (DraftState, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return DraftState{}, fmt.Errorf("%w: draft text is required", apperr.ErrValidation)
	}
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return DraftState{}, err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("%w: draft %s not found", apperr.ErrValidation, key)
	}
	if index < 0 || index >= len(d.variants) {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("%w: draft index %d out of range", apperr.ErrValidation, index)
	}
	d.variants[index].Text = text
	d.variants[index].Summary = ""
	d.variants[index].Prompt = stalePromptMeta(d.variants[index].Prompt)
	siblings := m.staleSiblingPromptsLocked(chatID, d.groupID, d.key)
	d.dirty = true
	state := d.view()
	m.draftMu.Unlock()
	if err := m.persistDraft(ctx, chatID, key); err != nil {
		return DraftState{}, err
	}
	for _, siblingKey := range siblings {
		if err := m.persistDraft(ctx, chatID, siblingKey); err != nil {
			return DraftState{}, err
		}
	}
	m.armGroupTimer(chatID, state.GroupID)
	return state, nil
}

// addDraftVariant appends and selects a generated variant.
func (m *Manager) addDraftVariant(ctx context.Context, chatID int64, key string, v Variant) (DraftState, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.addDraftVariantLocked(ctx, chatID, key, v)
}

func (m *Manager) addDraftVariantLocked(ctx context.Context, chatID int64, key string, v Variant) (DraftState, error) {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return DraftState{}, err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("chat: draft %s lost during regeneration", key)
	}
	// A provider that returns nothing must not become a blank variant the
	// user can select and commit.
	if strings.TrimSpace(v.Text) == "" {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("%w: empty reply", apperr.ErrUpstream)
	}
	if v.Summary == "" {
		if summary, ok := m.takeCommandSummary(chatID, d.groupID, identityOfDraft(d)); ok {
			v.Summary = summary
		}
	}
	d.variants = append(d.variants, v)
	d.index = len(d.variants) - 1
	d.dirty = true
	// A regenerated variant now comes from this job; point the draft at it.
	d.meta.JobID = ""
	stampJobCorrelation(ctx, &d.meta)
	state := d.view()
	m.draftMu.Unlock()
	if err := m.persistDraft(ctx, chatID, key); err != nil {
		return DraftState{}, err
	}
	m.armGroupTimer(chatID, state.GroupID)
	return state, nil
}

// CommitGroup writes selected variants to chatlog and removes the draft group.
func (m *Manager) CommitGroup(ctx context.Context, chatID int64, groupID string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.commitGroupLocked(ctx, chatID, groupID)
}

func (m *Manager) commitGroupLocked(ctx context.Context, chatID int64, groupID string) error {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	drafts := make([]*draftState, 0)
	for _, d := range m.drafts[chatID] {
		if d.groupID == groupID {
			drafts = append(drafts, d)
		}
	}
	m.draftMu.Unlock()
	sort.Slice(drafts, func(i, j int) bool {
		if drafts[i].position != drafts[j].position {
			return drafts[i].position < drafts[j].position
		}
		return drafts[i].slot < drafts[j].slot
	})
	rows := make([]storage.CommittedTurn, 0, len(drafts))
	for _, d := range drafts {
		if d.pending {
			continue
		}
		if len(d.variants) == 0 {
			continue
		}
		v := d.variants[d.index]
		// A whitespace-only variant is never a message: the untouched blank
		// greeting default and any suppressed reply are dropped instead of
		// committing an empty assistant turn.
		if strings.TrimSpace(v.Text) == "" {
			continue
		}
		meta := withReasoning(d.meta, v.Reasoning)
		meta.GroupID = d.groupID
		meta.Slot = d.slot
		meta.Phase = d.kind
		meta.Prompt = v.Prompt
		meta.ReplyToDraftKeys = append([]string(nil), d.replyToDraftKeys...)
		var member *int64
		if d.ownerKind == "party" {
			id := d.ownerMember
			member = &id
		}
		origin := ""
		switch d.kind {
		case "greeting":
			origin = "greeting"
		case "party":
			origin = "party"
		case "universe_reaction":
			origin = "universe"
		}
		rows = append(rows, storage.CommittedTurn{
			DraftKey: d.key, Role: "assistant", Member: member,
			Text: v.Text, Summary: v.Summary, Origin: origin,
			Position: d.position, Meta: meta,
		})
	}
	// One transaction inserts every selected turn and removes the group, so a
	// mid-commit failure leaves the group open instead of duplicating replies
	// on retry.
	committed, err := m.store.CommitTurnGroup(ctx, chatID, groupID, rows)
	if err != nil {
		return err
	}
	m.dropDraftCache(chatID, groupID)
	m.disarmGroupTimer(chatID, groupID)
	if len(committed) == 0 {
		return nil
	}
	oldest := int64(0)
	for _, turn := range committed {
		if oldest == 0 || turn.ID < oldest {
			oldest = turn.ID
		}
	}
	m.notify(chatID, scroll.Change{OldestTouched: oldest, Kind: scroll.ChangeAppended})
	return nil
}

// CommitAllDraftGroups commits every pending group (next user turn).
func (m *Manager) CommitAllDraftGroups(ctx context.Context, chatID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.commitAllDraftGroupsLocked(ctx, chatID)
}

func (m *Manager) commitAllDraftGroupsLocked(ctx context.Context, chatID int64) error {
	groups, err := m.store.ListTurnGroups(ctx, chatID)
	if err != nil {
		return err
	}
	// Also handle greeting drafts without a group row.
	seenGreeting := false
	for _, g := range groups {
		if g.GroupID == greetingGroupID {
			seenGreeting = true
		}
		if err := m.commitGroupLocked(ctx, chatID, g.GroupID); err != nil {
			return err
		}
	}
	if !seenGreeting {
		if err := m.commitGroupLocked(ctx, chatID, greetingGroupID); err != nil {
			return err
		}
	}
	return nil
}
