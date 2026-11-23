package chat

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

// CreateDraft creates one transient message slot. The chat lock serializes
// the draft row, the in-memory cache, and any group that references it.
func (m *Manager) CreateDraft(ctx context.Context, chatID int64, d DraftState) (DraftState, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.createDraftLocked(ctx, chatID, d)
}

// createDraftLocked creates a draft row; the caller holds the chat lock.
func (m *Manager) createDraftLocked(ctx context.Context, chatID int64, d DraftState) (DraftState, error) {
	st, err := newDraftState(d)
	if err != nil {
		return DraftState{}, err
	}
	// A generation can finish after its group was committed/deleted. Refuse
	// the write instead of leaving an orphan draft no group listing shows.
	if _, err := m.store.GetTurnGroup(ctx, chatID, st.groupID); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			return DraftState{}, fmt.Errorf("%w: draft group %s is gone", apperr.ErrValidation, st.groupID)
		}
		return DraftState{}, err
	}
	stampJobCorrelation(ctx, &st.meta)
	// A held /lastreply summary applies to a real variant, not to a pending
	// placeholder (which has no variant to write).
	if len(st.variants) > 0 {
		if summary, ok := m.takeCommandSummary(chatID, st.groupID, identityOfDraft(st)); ok {
			st.variants[st.index].Summary = summary
		}
	}
	if err := m.store.PutTurnDraft(ctx, chatID, m.draftRecord(st)); err != nil {
		return DraftState{}, err
	}
	m.cacheDraft(chatID, st)
	return st.view(), nil
}

// newDraftState validates one draft and builds its in-memory form.
func newDraftState(d DraftState) (*draftState, error) {
	if d.GroupID == "" || d.Slot == "" {
		return nil, fmt.Errorf("%w: draft group and slot are required", apperr.ErrValidation)
	}
	if d.DraftKey == "" {
		d.DraftKey = draftKeyFor(d.GroupID, d.Slot)
	}
	// A pending placeholder reserves its slot before the call starts, so it
	// has no variants yet. Everything else must carry at least one.
	if len(d.Variants) == 0 && !d.Pending {
		return nil, fmt.Errorf("%w: draft variants are required", apperr.ErrValidation)
	}
	meta := d.Meta
	meta.GroupID = d.GroupID
	meta.Slot = d.Slot
	meta.Phase = d.Kind
	meta.OwnerKind = d.OwnerKind
	meta.OwnerMember = d.OwnerMember
	meta.TargetKind = d.TargetKind
	meta.TargetMember = d.TargetMember
	meta.TargetMembers = d.TargetMembers
	meta.ReplyToTurnIDs = d.ReplyToTurnIDs
	meta.ReplyToDraftKeys = d.ReplyToDraftKeys
	meta.AnchorTurnID = d.AnchorTurnID
	st := &draftState{
		key: d.DraftKey, groupID: d.GroupID, slot: d.Slot, kind: d.Kind,
		ownerKind: d.OwnerKind, ownerMember: d.OwnerMember,
		targetKind: d.TargetKind, targetMember: d.TargetMember, targetMembers: d.TargetMembers,
		replyToTurnIDs: d.ReplyToTurnIDs, replyToDraftKeys: d.ReplyToDraftKeys,
		variants: make([]Variant, len(d.Variants)), index: d.Index,
		dirty: d.Dirty, stale: d.Stale, pending: d.Pending, canRegenerate: d.CanRegenerate,
		targetTurnID: d.TargetTurnID, position: d.Position, anchorID: d.AnchorTurnID,
		autoCommitAt: d.AutoCommitAt, meta: meta,
	}
	for i, text := range d.Variants {
		summary := ""
		if i < len(d.Summaries) {
			summary = d.Summaries[i]
		}
		reasoning := ""
		if i < len(d.Reasons) {
			reasoning = d.Reasons[i]
		}
		var prompt *storage.PromptMeta
		if i < len(d.Prompts) {
			prompt = d.Prompts[i]
		}
		st.variants[i] = Variant{Text: text, Summary: summary, Reasoning: reasoning, Prompt: prompt}
	}
	if st.index < 0 || st.index >= len(st.variants) {
		st.index = 0
	}
	return st, nil
}

// CreateTurnGroup creates/updates a group row.
func (m *Manager) CreateTurnGroup(ctx context.Context, chatID int64, groupID string, anchor int64, state string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.createTurnGroupLocked(ctx, chatID, groupID, anchor, state)
}

// createTurnGroupLocked writes a group row; the caller holds the chat lock.
func (m *Manager) createTurnGroupLocked(ctx context.Context, chatID int64, groupID string, anchor int64, state string) error {
	now := time.Now().Unix()
	return m.store.CreateTurnGroup(ctx, chatID, storage.TurnGroupRecord{
		GroupID: groupID, AnchorTurnID: anchor, State: state,
		CreatedAt: now, UpdatedAt: now,
	})
}

// ListDraftGroups returns the active groups and their drafts.
func (m *Manager) ListDraftGroups(ctx context.Context, chatID int64) ([]DraftGroup, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.listDraftGroupsLocked(ctx, chatID)
}

// listDraftGroupsLocked reads groups and may seed the greeting draft; the
// caller holds the chat lock.
func (m *Manager) listDraftGroupsLocked(ctx context.Context, chatID int64) ([]DraftGroup, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if err := m.ensureGreetingDraft(ctx, chatID, settings); err != nil {
		return nil, err
	}
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return nil, err
	}
	groups, err := m.store.ListTurnGroups(ctx, chatID)
	if err != nil {
		return nil, err
	}
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	out := make([]DraftGroup, 0, len(groups))
	for _, g := range groups {
		drafts := []DraftState{}
		for _, d := range m.drafts[chatID] {
			if d.groupID == g.GroupID {
				drafts = append(drafts, d.view())
			}
		}
		sort.Slice(drafts, func(i, j int) bool {
			if drafts[i].Position != drafts[j].Position {
				return drafts[i].Position < drafts[j].Position
			}
			return drafts[i].Slot < drafts[j].Slot
		})
		out = append(out, DraftGroup{
			GroupID: g.GroupID, AnchorTurnID: g.AnchorTurnID,
			State: g.State, AutoCommitAt: g.AutoCommitAt, Drafts: drafts,
		})
	}
	return out, nil
}

// ListDrafts returns all active drafts.
func (m *Manager) ListDrafts(ctx context.Context, chatID int64) ([]DraftState, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	groups, err := m.listDraftGroupsLocked(ctx, chatID)
	if err != nil {
		return nil, err
	}
	out := []DraftState{}
	for _, g := range groups {
		out = append(out, g.Drafts...)
	}
	return out, nil
}

// DraftView returns one draft by key.
func (m *Manager) DraftView(ctx context.Context, chatID int64, key string) (DraftState, bool) {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return DraftState{}, false
	}
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	d := m.drafts[chatID][key]
	if d == nil {
		return DraftState{}, false
	}
	return d.view(), true
}

func (m *Manager) groupTimerKey(chatID int64, groupID string) string {
	return strconv.FormatInt(chatID, 10) + ":" + groupID
}

// finalizeGroupAfterPhases marks a reply/party group transient and arms its
// autosave. It runs even when a party phase fails, so a group can never stay
// "generating" with no timer and the main reply still commits. The group-row
// update is best-effort: the timer still runs if it fails.
func (m *Manager) finalizeGroupAfterPhases(ctx context.Context, chatID int64, groupID string, anchorID, anchorTS int64) {
	_ = m.store.UpdateTurnGroup(ctx, chatID, storage.TurnGroupRecord{
		GroupID: groupID, AnchorTurnID: anchorID, State: "transient",
		CreatedAt: anchorTS, UpdatedAt: time.Now().Unix(),
	})
	m.armGroupTimer(chatID, groupID)
}

func (m *Manager) armGroupTimer(chatID int64, groupID string) {
	if groupID == "" || groupID == greetingGroupID || m.DraftTimeout <= 0 {
		return
	}
	key := m.groupTimerKey(chatID, groupID)
	m.draftMu.Lock()
	if t := m.draftTimers[key]; t != nil {
		t.Stop()
	}
	m.draftTimers[key] = time.AfterFunc(m.DraftTimeout, func() {
		_ = m.CommitGroup(context.Background(), chatID, groupID)
	})
	m.draftMu.Unlock()
}

func (m *Manager) disarmGroupTimer(chatID int64, groupID string) {
	key := m.groupTimerKey(chatID, groupID)
	m.draftMu.Lock()
	if t := m.draftTimers[key]; t != nil {
		t.Stop()
		delete(m.draftTimers, key)
	}
	m.draftMu.Unlock()
}

func (m *Manager) clearDraftState(chatID int64) {
	prefix := strconv.FormatInt(chatID, 10) + ":"
	m.draftMu.Lock()
	for key, timer := range m.draftTimers {
		if strings.HasPrefix(key, prefix) {
			timer.Stop()
			delete(m.draftTimers, key)
		}
	}
	delete(m.drafts, chatID)
	delete(m.draftLoaded, chatID)
	m.draftMu.Unlock()
}

func (m *Manager) closeDrafts() {
	m.draftMu.Lock()
	for key, timer := range m.draftTimers {
		timer.Stop()
		delete(m.draftTimers, key)
	}
	m.drafts = map[int64]map[string]*draftState{}
	m.draftLoaded = map[int64]bool{}
	m.draftMu.Unlock()
}

// DeleteDraft removes one transient draft by key (placeholder cleanup).
func (m *Manager) DeleteDraft(ctx context.Context, chatID int64, key string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.store.DeleteTurnDraft(ctx, chatID, key); err != nil {
		return err
	}
	m.draftMu.Lock()
	if m.drafts[chatID] != nil {
		delete(m.drafts[chatID], key)
	}
	m.draftMu.Unlock()
	return nil
}

// DeleteDraftsForMember removes transient drafts owned by a party member.
func (m *Manager) DeleteDraftsForMember(ctx context.Context, chatID, memberID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.deleteDraftsForMemberLocked(ctx, chatID, memberID)
}

// deleteDraftsForMemberLocked removes a member's drafts; the caller holds the
// chat lock.
func (m *Manager) deleteDraftsForMemberLocked(ctx context.Context, chatID, memberID int64) error {
	_ = m.loadDrafts(ctx, chatID)
	m.draftMu.Lock()
	keys := []string{}
	for key, d := range m.drafts[chatID] {
		if d.ownerKind == "party" && d.ownerMember == memberID {
			keys = append(keys, key)
		}
	}
	m.draftMu.Unlock()
	for _, key := range keys {
		if err := m.store.DeleteTurnDraft(ctx, chatID, key); err != nil {
			return err
		}
		m.draftMu.Lock()
		delete(m.drafts[chatID], key)
		m.draftMu.Unlock()
	}
	return nil
}
