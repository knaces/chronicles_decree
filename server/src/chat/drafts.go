// Transient turn groups and drafts: the regeneration system.
package chat

import (
	"context"
	"fmt"
	"sync/atomic"
	"time"

	"chronicles-decree/server/src/storage"
)

const greetingGroupID = "greeting"

// DraftState is the API view of one transient message slot.
type DraftState struct {
	DraftKey         string                `json:"draft_key"`
	GroupID          string                `json:"group_id"`
	Slot             string                `json:"slot"`
	Kind             string                `json:"kind"`
	OwnerKind        string                `json:"owner_kind"`
	OwnerMember      int64                 `json:"owner_member,omitempty"`
	TargetKind       string                `json:"target_kind"`
	TargetMember     int64                 `json:"target_member,omitempty"`
	TargetMembers    []int64               `json:"target_members,omitempty"`
	ReplyToTurnIDs   []int64               `json:"reply_to_turn_ids,omitempty"`
	ReplyToDraftKeys []string              `json:"reply_to_draft_keys,omitempty"`
	Variants         []string              `json:"variants"`
	Reasons          []string              `json:"reasons,omitempty"`
	Summaries        []string              `json:"-"`
	Prompts          []*storage.PromptMeta `json:"prompts,omitempty"`
	Index            int                   `json:"index"`
	Total            int                   `json:"total"`
	Dirty            bool                  `json:"dirty"`
	Stale            bool                  `json:"stale"`
	Pending          bool                  `json:"pending,omitempty"`
	CanRegenerate    bool                  `json:"can_regenerate"`
	TargetTurnID     int64                 `json:"target_turn_id,omitempty"`
	Position         float64               `json:"position"`
	AnchorTurnID     int64                 `json:"anchor_turn_id,omitempty"`
	AutoCommitAt     int64                 `json:"auto_commit_at,omitempty"`
	Meta             storage.TurnMeta      `json:"meta,omitempty"`
}

// DraftGroup is one transient generation group.
type DraftGroup struct {
	GroupID      string       `json:"group_id"`
	AnchorTurnID int64        `json:"anchor_turn_id,omitempty"`
	State        string       `json:"state"`
	AutoCommitAt int64        `json:"auto_commit_at,omitempty"`
	Drafts       []DraftState `json:"drafts"`
}

type draftState struct {
	key              string
	groupID          string
	slot             string
	kind             string
	ownerKind        string
	ownerMember      int64
	targetKind       string
	targetMember     int64
	targetMembers    []int64
	replyToTurnIDs   []int64
	replyToDraftKeys []string
	variants         []Variant
	index            int
	dirty            bool
	stale            bool
	pending          bool
	canRegenerate    bool
	targetTurnID     int64
	position         float64
	anchorID         int64
	autoCommitAt     int64
	meta             storage.TurnMeta
}

// groupSeq disambiguates group ids created inside the same clock tick (the
// platform clock can be coarse enough for two rapid replies to collide).
var groupSeq atomic.Uint64

func newGroupID(chatID int64) string {
	return fmt.Sprintf("g%d-%d-%d", chatID, time.Now().UnixNano(), groupSeq.Add(1))
}

func draftKeyFor(groupID, slot string) string {
	return "group:" + groupID + ":" + slot
}

func (d *draftState) view() DraftState {
	texts := make([]string, len(d.variants))
	reasons := make([]string, len(d.variants))
	prompts := make([]*storage.PromptMeta, len(d.variants))
	hasReason := false
	hasPrompt := false
	for i, v := range d.variants {
		texts[i] = v.Text
		reasons[i] = v.Reasoning
		prompts[i] = v.Prompt
		if v.Reasoning != "" {
			hasReason = true
		}
		if v.Prompt != nil {
			hasPrompt = true
		}
	}
	if !hasReason {
		reasons = nil
	}
	if !hasPrompt {
		prompts = nil
	}
	return DraftState{
		DraftKey: d.key, GroupID: d.groupID, Slot: d.slot, Kind: d.kind,
		OwnerKind: d.ownerKind, OwnerMember: d.ownerMember,
		TargetKind: d.targetKind, TargetMember: d.targetMember, TargetMembers: d.targetMembers,
		ReplyToTurnIDs: d.replyToTurnIDs, ReplyToDraftKeys: d.replyToDraftKeys,
		Variants: texts, Reasons: reasons, Prompts: prompts, Index: d.index, Total: len(texts),
		Dirty: d.dirty, Stale: d.stale, Pending: d.pending, CanRegenerate: d.canRegenerate,
		TargetTurnID: d.targetTurnID, Position: d.position, AnchorTurnID: d.anchorID,
		AutoCommitAt: d.autoCommitAt, Meta: d.meta,
	}
}

func (m *Manager) draftRecord(d *draftState) storage.TurnDraftRecord {
	return storage.TurnDraftRecord{
		DraftKey: d.key, GroupID: d.groupID, Slot: d.slot,
		TargetTurnID: d.targetTurnID, Position: d.position, AnchorTurnID: d.anchorID,
		Variants: encodeVariants(d.variants), Selected: d.index,
		Dirty: d.dirty, Stale: d.stale, Pending: d.pending, CanRegenerate: d.canRegenerate,
		AutoCommitAt: d.autoCommitAt, Meta: d.meta, UpdatedAt: time.Now().Unix(),
	}
}

func (m *Manager) loadDrafts(ctx context.Context, chatID int64) error {
	m.draftMu.Lock()
	loaded := m.draftLoaded[chatID]
	m.draftMu.Unlock()
	if loaded {
		return nil
	}
	rows, err := m.store.ListTurnDrafts(ctx, chatID)
	if err != nil {
		return err
	}
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	if m.draftLoaded[chatID] {
		return nil
	}
	if m.drafts[chatID] == nil {
		m.drafts[chatID] = map[string]*draftState{}
	}
	for _, rec := range rows {
		m.drafts[chatID][rec.DraftKey] = draftFromRecord(rec)
	}
	m.draftLoaded[chatID] = true
	return nil
}

func draftFromRecord(rec storage.TurnDraftRecord) *draftState {
	return &draftState{
		key: rec.DraftKey, groupID: rec.GroupID, slot: rec.Slot,
		kind: rec.Meta.Phase, ownerKind: rec.Meta.OwnerKind, ownerMember: rec.Meta.OwnerMember,
		targetKind: rec.Meta.TargetKind, targetMember: rec.Meta.TargetMember,
		targetMembers:  rec.Meta.TargetMembers,
		replyToTurnIDs: rec.Meta.ReplyToTurnIDs, replyToDraftKeys: rec.Meta.ReplyToDraftKeys,
		variants: decodeVariants(rec.Variants), index: rec.Selected,
		dirty: rec.Dirty, stale: rec.Stale, pending: rec.Pending, canRegenerate: rec.CanRegenerate,
		targetTurnID: rec.TargetTurnID, position: rec.Position, anchorID: rec.AnchorTurnID,
		autoCommitAt: rec.AutoCommitAt, meta: rec.Meta,
	}
}

func (m *Manager) persistDraft(ctx context.Context, chatID int64, key string) error {
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return nil
	}
	rec := m.draftRecord(d)
	m.draftMu.Unlock()
	return m.store.PutTurnDraft(ctx, chatID, rec)
}

func (m *Manager) cacheDraft(chatID int64, d *draftState) {
	m.draftMu.Lock()
	if m.drafts[chatID] == nil {
		m.drafts[chatID] = map[string]*draftState{}
	}
	m.drafts[chatID][d.key] = d
	m.draftMu.Unlock()
}

func (m *Manager) dropDraftCache(chatID int64, groupID string) {
	m.draftMu.Lock()
	for key, d := range m.drafts[chatID] {
		if d.groupID == groupID {
			delete(m.drafts[chatID], key)
		}
	}
	m.draftMu.Unlock()
}
