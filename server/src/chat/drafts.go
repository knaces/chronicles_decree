// Transient turn groups and drafts: the regeneration system.
package chat

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/summarizer"
)

const greetingGroupID = "greeting"

// DraftState is the API view of one transient message slot.
type DraftState struct {
	DraftKey         string           `json:"draft_key"`
	GroupID          string           `json:"group_id"`
	Slot             string           `json:"slot"`
	Kind             string           `json:"kind"`
	OwnerKind        string           `json:"owner_kind"`
	OwnerMember      int64            `json:"owner_member,omitempty"`
	TargetKind       string           `json:"target_kind"`
	TargetMember     int64            `json:"target_member,omitempty"`
	TargetMembers    []int64          `json:"target_members,omitempty"`
	ReplyToTurnIDs   []int64          `json:"reply_to_turn_ids,omitempty"`
	ReplyToDraftKeys []string         `json:"reply_to_draft_keys,omitempty"`
	Variants         []string         `json:"variants"`
	Reasons          []string         `json:"reasons,omitempty"`
	Summaries        []string         `json:"-"`
	Index            int              `json:"index"`
	Total            int              `json:"total"`
	Dirty            bool             `json:"dirty"`
	Stale            bool             `json:"stale"`
	CanRegenerate    bool             `json:"can_regenerate"`
	TargetTurnID     int64            `json:"target_turn_id,omitempty"`
	Position         float64          `json:"position"`
	AnchorTurnID     int64            `json:"anchor_turn_id,omitempty"`
	AutoCommitAt     int64            `json:"auto_commit_at,omitempty"`
	Meta             storage.TurnMeta `json:"meta,omitempty"`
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
	canRegenerate    bool
	targetTurnID     int64
	position         float64
	anchorID         int64
	autoCommitAt     int64
	meta             storage.TurnMeta
}

func newGroupID(chatID int64) string {
	return fmt.Sprintf("g%d-%d", chatID, time.Now().UnixNano())
}

func draftKeyFor(groupID, slot string) string {
	return "group:" + groupID + ":" + slot
}

func (d *draftState) view() DraftState {
	texts := make([]string, len(d.variants))
	reasons := make([]string, len(d.variants))
	hasReason := false
	for i, v := range d.variants {
		texts[i] = v.Text
		reasons[i] = v.Reasoning
		if v.Reasoning != "" {
			hasReason = true
		}
	}
	if !hasReason {
		reasons = nil
	}
	return DraftState{
		DraftKey: d.key, GroupID: d.groupID, Slot: d.slot, Kind: d.kind,
		OwnerKind: d.ownerKind, OwnerMember: d.ownerMember,
		TargetKind: d.targetKind, TargetMember: d.targetMember, TargetMembers: d.targetMembers,
		ReplyToTurnIDs: d.replyToTurnIDs, ReplyToDraftKeys: d.replyToDraftKeys,
		Variants: texts, Reasons: reasons, Index: d.index, Total: len(texts),
		Dirty: d.dirty, Stale: d.stale, CanRegenerate: d.canRegenerate,
		TargetTurnID: d.targetTurnID, Position: d.position, AnchorTurnID: d.anchorID,
		AutoCommitAt: d.autoCommitAt, Meta: d.meta,
	}
}

func (m *Manager) draftRecord(d *draftState) storage.TurnDraftRecord {
	return storage.TurnDraftRecord{
		DraftKey: d.key, GroupID: d.groupID, Slot: d.slot,
		TargetTurnID: d.targetTurnID, Position: d.position, AnchorTurnID: d.anchorID,
		Variants: encodeVariants(d.variants), Selected: d.index,
		Dirty: d.dirty, Stale: d.stale, CanRegenerate: d.canRegenerate,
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
		dirty: rec.Dirty, stale: rec.Stale, canRegenerate: rec.CanRegenerate,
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

// CreateDraft creates one transient message slot.
func (m *Manager) CreateDraft(ctx context.Context, chatID int64, d DraftState) (DraftState, error) {
	if d.GroupID == "" || d.Slot == "" {
		return DraftState{}, fmt.Errorf("%w: draft group and slot are required", apperr.ErrValidation)
	}
	if d.DraftKey == "" {
		d.DraftKey = draftKeyFor(d.GroupID, d.Slot)
	}
	if len(d.Variants) == 0 {
		return DraftState{}, fmt.Errorf("%w: draft variants are required", apperr.ErrValidation)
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
		dirty: d.Dirty, stale: d.Stale, canRegenerate: d.CanRegenerate,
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
		st.variants[i] = Variant{Text: text, Summary: summary, Reasoning: reasoning}
	}
	if st.index < 0 || st.index >= len(st.variants) {
		st.index = 0
	}
	if err := m.store.PutTurnDraft(ctx, chatID, m.draftRecord(st)); err != nil {
		return DraftState{}, err
	}
	m.cacheDraft(chatID, st)
	return st.view(), nil
}

// CreateTurnGroup creates/updates a group row.
func (m *Manager) CreateTurnGroup(ctx context.Context, chatID int64, groupID string, anchor int64, state string) error {
	now := time.Now().Unix()
	return m.store.CreateTurnGroup(ctx, chatID, storage.TurnGroupRecord{
		GroupID: groupID, AnchorTurnID: anchor, State: state,
		CreatedAt: now, UpdatedAt: now,
	})
}

// ListDraftGroups returns the active groups and their drafts.
func (m *Manager) ListDraftGroups(ctx context.Context, chatID int64) ([]DraftGroup, error) {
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
	if len(out) == 0 {
		// Greeting drafts may exist without a group row in legacy data.
		drafts := []DraftState{}
		for _, d := range m.drafts[chatID] {
			if d.groupID == greetingGroupID {
				drafts = append(drafts, d.view())
			}
		}
		if len(drafts) > 0 {
			out = append(out, DraftGroup{GroupID: greetingGroupID, State: "transient", Drafts: drafts})
		}
	}
	return out, nil
}

// ListDrafts returns all active drafts.
func (m *Manager) ListDrafts(ctx context.Context, chatID int64) ([]DraftState, error) {
	groups, err := m.ListDraftGroups(ctx, chatID)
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

// SelectDraftVariant chooses one variant and resets the group timer.
func (m *Manager) SelectDraftVariant(ctx context.Context, chatID int64, key string, index int) (DraftState, error) {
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
	d.index = index
	d.dirty = true
	state := d.view()
	m.draftMu.Unlock()
	if err := m.persistDraft(ctx, chatID, key); err != nil {
		return DraftState{}, err
	}
	m.armGroupTimer(chatID, state.GroupID)
	return state, nil
}

// UpdateDraftVariant edits one variant text.
func (m *Manager) UpdateDraftVariant(ctx context.Context, chatID int64, key string, index int, text string) (DraftState, error) {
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
	d.dirty = true
	state := d.view()
	m.draftMu.Unlock()
	if err := m.persistDraft(ctx, chatID, key); err != nil {
		return DraftState{}, err
	}
	m.armGroupTimer(chatID, state.GroupID)
	return state, nil
}

// addDraftVariant appends and selects a generated variant.
func (m *Manager) addDraftVariant(ctx context.Context, chatID int64, key string, v Variant) (DraftState, error) {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return DraftState{}, err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return DraftState{}, fmt.Errorf("chat: draft %s lost during regeneration", key)
	}
	d.variants = append(d.variants, v)
	d.index = len(d.variants) - 1
	d.dirty = true
	state := d.view()
	m.draftMu.Unlock()
	if err := m.persistDraft(ctx, chatID, key); err != nil {
		return DraftState{}, err
	}
	m.armGroupTimer(chatID, state.GroupID)
	return state, nil
}

// CommitGroup writes selected variants to chatlog and removes the draft group.
func (m *Manager) CommitGroup(ctx context.Context, chatID int64, groupID string, final bool) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.commitGroupLocked(ctx, chatID, groupID, final)
}

func (m *Manager) commitGroupLocked(ctx context.Context, chatID int64, groupID string, final bool) error {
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
	if len(drafts) == 0 {
		_ = m.store.DeleteTurnGroup(ctx, chatID, groupID)
		return nil
	}
	sort.Slice(drafts, func(i, j int) bool {
		if drafts[i].position != drafts[j].position {
			return drafts[i].position < drafts[j].position
		}
		return drafts[i].slot < drafts[j].slot
	})
	committed := map[string]int64{}
	oldest := int64(0)
	for _, d := range drafts {
		if len(d.variants) == 0 {
			continue
		}
		v := d.variants[d.index]
		meta := withReasoning(d.meta, v.Reasoning)
		meta.GroupID = d.groupID
		meta.Slot = d.slot
		meta.Phase = d.kind
		meta.ReplyToDraftKeys = nil
		for _, key := range d.replyToDraftKeys {
			if id, ok := committed[key]; ok {
				meta.ReplyToTurnIDs = append(meta.ReplyToTurnIDs, id)
			}
		}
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
		turn, err := m.store.AppendChatTurnAtMeta(ctx, chatID, "assistant", member,
			v.Text, v.Summary, origin, d.position, meta)
		if err != nil {
			return err
		}
		committed[d.key] = turn.ID
		if oldest == 0 || turn.ID < oldest {
			oldest = turn.ID
		}
	}
	if err := m.store.DeleteTurnGroup(ctx, chatID, groupID); err != nil {
		return err
	}
	m.dropDraftCache(chatID, groupID)
	m.disarmGroupTimer(chatID, groupID)
	m.notify(chatID, scroll.Change{OldestTouched: oldest, Kind: scroll.ChangeAppended})
	_ = final
	return nil
}

// CommitAllDraftGroups commits every pending group (next user turn).
func (m *Manager) CommitAllDraftGroups(ctx context.Context, chatID int64, final bool) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.commitAllDraftGroupsLocked(ctx, chatID, final)
}

func (m *Manager) commitAllDraftGroupsLocked(ctx context.Context, chatID int64, final bool) error {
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
		if err := m.commitGroupLocked(ctx, chatID, g.GroupID, final); err != nil {
			return err
		}
	}
	if !seenGreeting {
		if err := m.commitGroupLocked(ctx, chatID, greetingGroupID, final); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) groupTimerKey(chatID int64, groupID string) string {
	return strconv.FormatInt(chatID, 10) + ":" + groupID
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
		_ = m.CommitGroup(context.Background(), chatID, groupID, false)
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

// ensureGreetingDraft seeds the one-slot greeting group.
func (m *Manager) ensureGreetingDraft(ctx context.Context, chatID int64, settings map[string]string) error {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	for _, d := range m.drafts[chatID] {
		if d.groupID == greetingGroupID {
			m.draftMu.Unlock()
			return nil
		}
	}
	m.draftMu.Unlock()
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	if len(turns) > 0 {
		return nil
	}
	variants, idx, ok := m.greetingVariantsForDraft(settings)
	if !ok {
		return nil
	}
	_ = m.CreateTurnGroup(ctx, chatID, greetingGroupID, 0, "transient")
	d := DraftState{
		DraftKey: greetingGroupID, GroupID: greetingGroupID, Slot: "greeting",
		Kind: "greeting", OwnerKind: "greeting", TargetKind: "user",
		Variants: variantTexts(variants), Index: idx, Dirty: true,
		CanRegenerate: false, Position: 1000,
		Meta: storage.TurnMeta{
			GroupID: greetingGroupID, Slot: "greeting", Phase: "greeting",
			OwnerKind: "greeting", TargetKind: "user", Source: "injected", System: true,
		},
	}
	_, err = m.CreateDraft(ctx, chatID, d)
	return err
}

func variantTexts(v []Variant) []string {
	out := make([]string, len(v))
	for i := range v {
		out[i] = v[i].Text
	}
	return out
}

func (m *Manager) greetingVariantsForDraft(settings map[string]string) ([]Variant, int, bool) {
	scenarioName := settings[SettingScenario]
	if scenarioName == "" || m.universes == nil {
		return nil, 0, false
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil, 0, false
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil, 0, false
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 {
		return nil, 0, false
	}
	if idx >= len(sc.FirstMessages) {
		idx = 0
	}
	variants := make([]Variant, len(sc.FirstMessages))
	for i, text := range sc.FirstMessages {
		variants[i] = Variant{Text: text}
	}
	return variants, idx, true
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

// DeleteDraftsForMember removes transient drafts owned by a party member.
func (m *Manager) DeleteDraftsForMember(ctx context.Context, chatID, memberID int64) error {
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

// DeleteGreetingDraft clears the greeting group before a scenario switch.
func (m *Manager) DeleteGreetingDraft(ctx context.Context, chatID int64) error {
	_ = m.loadDrafts(ctx, chatID)
	if err := m.store.DeleteTurnGroup(ctx, chatID, greetingGroupID); err != nil {
		return err
	}
	m.dropDraftCache(chatID, greetingGroupID)
	m.disarmGroupTimer(chatID, greetingGroupID)
	return nil
}

// EnsureGreetingGroup is the public greeting seed entry point.
func (m *Manager) EnsureGreetingGroup(ctx context.Context, chatID int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	return m.ensureGreetingDraft(ctx, chatID, settings)
}

// RegenerateDraft streams a new variant for an active draft.
func (m *Manager) RegenerateDraft(ctx context.Context, chatID int64, key string, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return fmt.Errorf("%w: draft %s not found", apperr.ErrValidation, key)
	}
	snapshot := d.view()
	m.draftMu.Unlock()
	if !snapshot.CanRegenerate {
		return fmt.Errorf("%w: this draft cannot be regenerated", apperr.ErrValidation)
	}
	member := int64(0)
	if snapshot.OwnerKind == "party" {
		member = snapshot.OwnerMember
	}
	var (
		gen  *generation
		msgs []api.Message
		err  error
	)
	switch snapshot.Kind {
	case "reply":
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
		if err == nil {
			msgs, err = m.buildMessagesForGeneration(ctx, chatID)
		}
	case "party":
		gen, err = m.preparePartyGeneration(ctx, chatID, member)
		if err == nil {
			msgs, err = m.partyMessagesForMember(ctx, chatID, member, false, m.mainDraftText(chatID, snapshot.GroupID))
		}
	case "universe_reaction":
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
		if err == nil {
			results := m.partyResultsFromDraftKeys(ctx, chatID, snapshot.ReplyToDraftKeys)
			kind := universeResponseSingleParty
			if snapshot.Meta.GroupMode == "grouped" {
				kind = universeResponseGroupParty
			}
			msgs, err = m.universeResponseMessages(ctx, chatID, kind, nil, results, m.mainDraftText(chatID, snapshot.GroupID))
		}
	default:
		return fmt.Errorf("%w: unsupported draft regeneration", apperr.ErrValidation)
	}
	if err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart, Member: member}); err != nil {
		return err
	}
	final, err := m.streamMember(ctx, gen, msgs, member, emit)
	if err != nil {
		return err
	}
	summary, stripped := summarizer.Extract(final)
	visible := m.applyOutbound(ctx, chatID, stripped)
	state, err := m.addDraftVariant(ctx, chatID, key, Variant{Text: visible, Summary: summary, Reasoning: gen.reasoning})
	if err != nil {
		return err
	}
	return emit(ReplyEvent{
		Kind: ReplyEventDone, Text: visible, Member: member,
		Swipe: &SwipeInfo{Index: state.Index, Total: state.Total},
	})
}

func (m *Manager) partyResultsFromDraftKeys(ctx context.Context, chatID int64, keys []string) []partyResult {
	names := m.memberNameMap(ctx, chatID)
	out := []partyResult{}
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	for _, key := range keys {
		d := m.drafts[chatID][key]
		if d == nil || len(d.variants) == 0 {
			continue
		}
		out = append(out, partyResult{
			Member: d.ownerMember, Name: names[d.ownerMember],
			Text: d.variants[d.index].Text, DraftKey: key,
		})
	}
	return out
}

// mainDraftText returns the selected variant of a group's main reply.
func (m *Manager) mainDraftText(chatID int64, groupID string) string {
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	d := m.drafts[chatID][draftKeyFor(groupID, "main")]
	if d == nil || len(d.variants) == 0 {
		return ""
	}
	idx := d.index
	if idx < 0 || idx >= len(d.variants) {
		idx = 0
	}
	return d.variants[idx].Text
}

// mainTurnReply returns a group's committed main reply text.
func mainTurnReply(turns []storage.ChatTurn) string {
	for _, t := range turns {
		slot := t.Meta.Slot
		if slot == "" {
			slot = defaultSlot(t)
		}
		if slot == "main" && t.Role == "assistant" {
			return t.Text
		}
	}
	return ""
}

// RegenerateTurn reopens a committed turn's group and streams a new target variant.
func (m *Manager) RegenerateTurn(ctx context.Context, chatID, turnID int64, emit func(ReplyEvent) error) error {
	if m.transport == nil {
		return fmt.Errorf("chat: reply transport not configured")
	}
	target, err := m.store.ChatTurnByID(ctx, chatID, turnID)
	if err != nil {
		return err
	}
	if target.Role != "assistant" {
		return fmt.Errorf("%w: only assistant turns can be regenerated", apperr.ErrValidation)
	}
	if target.Meta.System || target.Meta.Source == "injected" || target.Meta.OwnerKind == "greeting" {
		return fmt.Errorf("%w: this message cannot be regenerated", apperr.ErrValidation)
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	// Regeneration reopens a turn as swipes; only the newest group is
	// swipeable so moving history can never delete unrelated turns.
	if !inTailGroup(turns, target) {
		return fmt.Errorf("%w: only the newest group can be regenerated", apperr.ErrValidation)
	}
	groupID := target.Meta.GroupID
	if groupID == "" {
		groupID = newGroupID(chatID)
		target.Meta.GroupID = groupID
	}
	groupTurns := []storage.ChatTurn{}
	for _, t := range turns {
		if t.Meta.GroupID == groupID {
			groupTurns = append(groupTurns, t)
		}
	}
	if len(groupTurns) == 0 {
		groupTurns = []storage.ChatTurn{target}
	}
	// Build party results before deleting the group for universe reactions.
	partyResults := m.partyResultsFromTurns(ctx, chatID, groupTurns)

	// Plan the prompt family from metadata before deleting rows.
	member := int64(0)
	if target.Meta.OwnerKind == "party" {
		member = target.Meta.OwnerMember
	}
	var (
		gen  *generation
		msgs []api.Message
	)
	if target.Meta.OwnerKind == "universe" && target.Meta.TargetKind == "user" {
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
	} else if target.Meta.OwnerKind == "party" {
		gen, err = m.preparePartyGeneration(ctx, chatID, member)
	} else if target.Meta.OwnerKind == "universe" &&
		(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group") {
		gen, err = m.prepareGenerationFor(ctx, chatID, 0)
	} else {
		return fmt.Errorf("%w: unsupported regeneration target", apperr.ErrValidation)
	}
	if err != nil {
		return err
	}

	// Reopen group into drafts and remove committed rows.
	_ = m.CreateTurnGroup(ctx, chatID, groupID, target.Meta.AnchorTurnID, "transient")
	for _, t := range groupTurns {
		slot := t.Meta.Slot
		if slot == "" {
			slot = defaultSlot(t)
		}
		key := draftKeyFor(groupID, slot)
		kind := t.Meta.Phase
		if kind == "" {
			kind = defaultKind(t)
		}
		d := DraftState{
			DraftKey: key, GroupID: groupID, Slot: slot, Kind: kind,
			OwnerKind: t.Meta.OwnerKind, OwnerMember: t.Meta.OwnerMember,
			TargetKind: t.Meta.TargetKind, TargetMember: t.Meta.TargetMember,
			TargetMembers:    t.Meta.TargetMembers,
			ReplyToTurnIDs:   t.Meta.ReplyToTurnIDs,
			ReplyToDraftKeys: t.Meta.ReplyToDraftKeys,
			Variants:         []string{t.Text}, Index: 0,
			Dirty: t.ID == turnID, Stale: false,
			CanRegenerate: draftCanRegenerate(t.Meta),
			TargetTurnID:  t.ID, Position: t.Position,
			AnchorTurnID: t.Meta.AnchorTurnID, Meta: t.Meta,
		}
		if t.ID != turnID && containsInt64(t.Meta.ReplyToTurnIDs, turnID) {
			d.Stale = true
		}
		if _, err := m.CreateDraft(ctx, chatID, d); err != nil {
			return err
		}
	}
	for _, t := range groupTurns {
		_ = m.store.DeleteChatTurn(ctx, chatID, t.ID)
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeDeleted})
	targetKey := draftKeyFor(groupID, func() string {
		if target.Meta.Slot != "" {
			return target.Meta.Slot
		}
		return defaultSlot(target)
	}())

	if target.Meta.OwnerKind == "universe" &&
		(target.Meta.TargetKind == "party" || target.Meta.TargetKind == "party_group") {
		kind := universeResponseSingleParty
		if target.Meta.TargetKind == "party_group" {
			kind = universeResponseGroupParty
		}
		msgs, err = m.universeResponseMessages(ctx, chatID, kind, nil, partyResults, mainTurnReply(groupTurns))
	} else if target.Meta.OwnerKind == "party" {
		msgs, err = m.partyMessagesForMember(ctx, chatID, member, false, mainTurnReply(groupTurns))
	} else {
		msgs, err = m.buildMessagesForGeneration(ctx, chatID)
	}
	if err != nil {
		return err
	}
	if err := emit(ReplyEvent{Kind: ReplyEventStart, Member: member}); err != nil {
		return err
	}
	final, err := m.streamMember(ctx, gen, msgs, member, emit)
	if err != nil {
		return err
	}
	summary, stripped := summarizer.Extract(final)
	visible := m.applyOutbound(ctx, chatID, stripped)
	state, err := m.addDraftVariant(ctx, chatID, targetKey, Variant{Text: visible, Summary: summary, Reasoning: gen.reasoning})
	if err != nil {
		return err
	}
	return emit(ReplyEvent{
		Kind: ReplyEventDone, Text: visible, Member: member,
		Swipe: &SwipeInfo{Index: state.Index, Total: state.Total},
	})
}

func defaultSlot(t storage.ChatTurn) string {
	if t.Meta.Slot != "" {
		return t.Meta.Slot
	}
	if t.Origin == "greeting" {
		return "greeting"
	}
	if t.Member != nil && *t.Member > 0 {
		return fmt.Sprintf("party:%d", *t.Member)
	}
	if t.Origin == "universe" {
		return "universe:1"
	}
	return "main"
}

func defaultKind(t storage.ChatTurn) string {
	switch t.Origin {
	case "greeting":
		return "greeting"
	case "party":
		return "party"
	case "universe":
		return "universe_reaction"
	default:
		return "reply"
	}
}

func (m *Manager) partyResultsFromTurns(ctx context.Context, chatID int64, turns []storage.ChatTurn) []partyResult {
	names := m.memberNameMap(ctx, chatID)
	out := []partyResult{}
	for _, t := range turns {
		if t.Origin != "party" || t.Member == nil {
			continue
		}
		out = append(out, partyResult{
			Member: *t.Member, Name: names[*t.Member], Text: t.Text, TurnID: t.ID,
		})
	}
	return out
}

func containsInt64(values []int64, target int64) bool {
	for _, v := range values {
		if v == target {
			return true
		}
	}
	return false
}
