// Chat-wide current-turn buffer and sync event hub (Phase 1B).
//
// Scope is derived from the newest boundary (user or greeting) by position;
// completed rows are the source of truth and already live in chatlog. This
// manager only keeps the in-flight candidate text, reserved positions, and the
// chat-wide sequence that lets a client verify it did not miss an event.
package chat

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/storage"
)

const (
	// syncEventBuffer bounds the per-chat replay ring. Deltas fill it fast;
	// a cursor older than the ring falls back to a full snapshot.
	syncEventBuffer = 512
	// syncSubBuffer bounds one subscriber's live queue. A slow subscriber is
	// dropped and recovers by snapshot on its next reconnect.
	syncSubBuffer = 256
)

// Candidate is one selectable text for a slot. Phase 1B generates one
// candidate per slot; later swipes append more without changing identity.
type Candidate struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Reasoning string `json:"reasoning,omitempty"`
	Summary   string `json:"summary,omitempty"`
	Prompt    *storage.PromptMeta
	Dirty     bool `json:"dirty,omitempty"`
}

// Slot is one ordered position in the current turn. Key is stable across
// commits: user | main | party:<id> | universe:<n> | party:group | greeting.
type Slot struct {
	Key        string
	TmpID      string
	Member     int64
	ParentID   int64
	Parents    []int64
	Candidates []Candidate
	Index      int
	Committed  int64
	Reserved   float64
	Pending    bool
	Locked     bool
	JobID      string
	Error      string
	Code       string

	// streamSeq orders deltas/retracts for one candidate.
	streamSeq int64

	// Pipeline-owned insert data; never serialized directly.
	Role   string
	Origin string
	Meta   storage.TurnMeta
	Prompt *storage.PromptMeta
}

// CurrentTurn is the in-memory frontier for one chat.
type CurrentTurn struct {
	AnchorID  int64
	ParentID  int64
	Position  float64
	Token     string
	Slots     []*Slot
	activeUni string

	index map[string]*Slot
}

func (t *CurrentTurn) reindex() {
	t.index = make(map[string]*Slot, len(t.Slots))
	for _, slot := range t.Slots {
		t.index[slot.Key] = slot
	}
}

// cloneTurn deep-copies a turn for snapshots; callers must not observe later
// mutations.
func cloneTurn(turn *CurrentTurn) *CurrentTurn {
	if turn == nil {
		return nil
	}
	out := &CurrentTurn{
		AnchorID: turn.AnchorID, ParentID: turn.ParentID, Position: turn.Position,
		Token: turn.Token, activeUni: turn.activeUni,
	}
	out.Slots = make([]*Slot, 0, len(turn.Slots))
	for _, slot := range turn.Slots {
		cp := *slot
		cp.Parents = append([]int64(nil), slot.Parents...)
		cp.Candidates = append([]Candidate(nil), slot.Candidates...)
		out.Slots = append(out.Slots, &cp)
	}
	out.reindex()
	return out
}

// SyncEvent is one chat-wide ordered event. Seq is assigned under the
// manager lock in the same critical section that mutated the turn.
type SyncEvent struct {
	Seq  int64
	Name string
	Data any
}

// SyncEventData is the common payload for slot-level chat sync events.
type SyncEventData struct {
	AnchorID    int64             `json:"anchor_id,omitempty"`
	ParentID    int64             `json:"parent_id,omitempty"`
	Position    float64           `json:"position,omitempty"`
	Slots       []SyncSlot        `json:"slots,omitempty"`
	TurnID      string            `json:"turn_id,omitempty"`
	TmpID       string            `json:"tmp_id,omitempty"`
	Slot        string            `json:"slot,omitempty"`
	Member      int64             `json:"member,omitempty"`
	TargetID    int64             `json:"target_id,omitempty"`
	CandidateID string            `json:"candidate_id,omitempty"`
	StreamSeq   int64             `json:"stream_seq,omitempty"`
	Text        string            `json:"text,omitempty"`
	Reasoning   string            `json:"reasoning,omitempty"`
	Summary     string            `json:"summary,omitempty"`
	Chars       int               `json:"chars,omitempty"`
	Final       bool              `json:"final,omitempty"`
	CommittedID int64             `json:"committed_id,omitempty"`
	Error       string            `json:"error,omitempty"`
	Code        string            `json:"code,omitempty"`
	Turn        *storage.ChatTurn `json:"turn,omitempty"`
	ID          int64             `json:"id,omitempty"`
	IDs         []int64           `json:"ids,omitempty"`
}

type chatSync struct {
	epoch  int64
	seq    int64
	turn   *CurrentTurn
	events []SyncEvent
	subs   map[chan SyncEvent]struct{}
}

// TurnManager owns per-chat current turns and the chat-wide event sequence.
type TurnManager struct {
	mu    sync.Mutex
	chats map[int64]*chatSync

	epochSeq atomic.Int64
	tmpSeq   atomic.Uint64
	turnSeq  atomic.Uint64
}

func newTurnManager() *TurnManager {
	return &TurnManager{chats: map[int64]*chatSync{}}
}

// ensureLocked returns the chat's sync state, allocating a new epoch when the
// chat was closed/deleted or first opened.
func (tm *TurnManager) ensureLocked(chatID int64) *chatSync {
	cs := tm.chats[chatID]
	if cs == nil {
		cs = &chatSync{
			epoch: tm.epochSeq.Add(1),
			subs:  map[chan SyncEvent]struct{}{},
		}
		tm.chats[chatID] = cs
	}
	return cs
}

// state returns the current epoch, seq, and a turn copy.
func (tm *TurnManager) state(chatID int64) (int64, int64, *CurrentTurn) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	return cs.epoch, cs.seq, cloneTurn(cs.turn)
}

func (tm *TurnManager) tokenValid(chatID int64, token string) bool {
	if token == "" {
		return false
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	return cs != nil && cs.turn != nil && cs.turn.Token == token
}

// BeginWithUser replaces the chat's current turn with a committed user
// boundary anchor. The buffer never holds a user candidate (M-2): the anchor is
// an identity slot only, and the main stage streams at anchor+1000.
func (tm *TurnManager) BeginWithUser(chatID int64, anchor storage.ChatTurn, mainPosition float64, mainMeta storage.TurnMeta) *CurrentTurn {
	return tm.BeginWithAnchor(chatID, anchor, "user", "main", mainPosition, mainMeta, nil)
}

// KeptSlots deep-clones every live slot ordered at or before the edge position.
// A destructive regenerate snapshots its kept predecessors (R3 keeps the
// primary, F5 keeps the primary and party) before deleting the tail and
// reinstalls them with the same candidate ids so `slot_select` stays valid.
func (tm *TurnManager) KeptSlots(chatID int64, edge storage.TurnEdge) []*Slot {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil || len(cs.turn.Slots) == 0 {
		return nil
	}
	out := make([]*Slot, 0, len(cs.turn.Slots))
	for _, slot := range cs.turn.Slots {
		if slot.Reserved > edge.Position {
			continue
		}
		cp := *slot
		cp.Parents = append([]int64(nil), slot.Parents...)
		cp.Candidates = append([]Candidate(nil), slot.Candidates...)
		cp.Pending = false
		out = append(out, &cp)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// LiveTouchesIDs reports whether the live turn is anchored on, or has a
// committed slot pointing at, any of ids. Delete paths drop the overlay only
// when it was actually touched, so deleting an older sealed turn never closes
// the live turn.
func (tm *TurnManager) LiveTouchesIDs(chatID int64, ids []int64) bool {
	if len(ids) == 0 {
		return false
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return false
	}
	target := make(map[int64]bool, len(ids))
	for _, id := range ids {
		target[id] = true
	}
	if target[cs.turn.AnchorID] {
		return true
	}
	for _, slot := range cs.turn.Slots {
		if slot.Committed != 0 && target[slot.Committed] {
			return true
		}
	}
	return false
}

// BeginWithAnchor mints a new token and installs a committed anchor row as an
// identity slot with no candidate. mainKey names the streaming stage: "main"
// for a new prompt, "main:continue" for a continuation so it never overwrites
// the prior primary slot. The anchor key is the row's stable slot ("user",
// "greeting", or its stored slot key for a continue tail). kept installs
// clones captured before a destructive regenerate first; an anchor or pending
// main slot that is already present is not duplicated, and the full set is
// published in one reset.
func (tm *TurnManager) BeginWithAnchor(chatID int64, anchor storage.ChatTurn, anchorKey, mainKey string, mainPosition float64, mainMeta storage.TurnMeta, kept []*Slot) *CurrentTurn {
	token := fmt.Sprintf("turn-%d-%d", chatID, tm.turnSeq.Add(1))
	haveAnchor, haveMain := false, false
	turn := &CurrentTurn{
		AnchorID: anchor.ID, ParentID: anchor.ParentID, Position: anchor.Position,
		Token: token,
	}
	for _, slot := range kept {
		if slot == nil {
			continue
		}
		turn.Slots = append(turn.Slots, slot)
		if slot.Key == anchorKey {
			haveAnchor = true
		}
		if slot.Key == mainKey {
			haveMain = true
		}
	}
	if !haveAnchor {
		turn.Slots = append(turn.Slots, &Slot{
			Key: anchorKey, Member: 0, ParentID: anchor.ParentID, Committed: anchor.ID,
			Reserved: anchor.Position, Role: anchor.Role, Meta: anchor.Meta,
		})
	}
	if !haveMain {
		turn.Slots = append(turn.Slots, &Slot{
			Key: mainKey, TmpID: tm.newTmpID(), Member: 0, ParentID: anchor.ID,
			Reserved: mainPosition, Pending: true,
			Role: "assistant", Origin: "",
			Meta: mainMeta,
		})
	}
	// Positional order is the display order (M-15); kept clones keep their
	// candidates and ids untouched.
	sort.SliceStable(turn.Slots, func(i, j int) bool {
		return turn.Slots[i].Reserved < turn.Slots[j].Reserved
	})
	turn.reindex()

	tm.mu.Lock()
	cs := tm.ensureLocked(chatID)
	if old := cs.turn; old != nil {
		tm.publishLocked(cs, "current_turn_closed", SyncEventData{
			AnchorID: old.AnchorID, ParentID: old.ParentID, Position: old.Position,
			Slots: slotsToSync(old.Slots),
		})
	}
	cs.turn = turn
	payload := SyncEventData{
		AnchorID: anchor.ID, ParentID: anchor.ParentID, Position: anchor.Position,
		Slots: slotsToSync(turn.Slots),
	}
	tm.publishLocked(cs, "current_turn_reset", payload)
	cp := cloneTurn(turn)
	tm.mu.Unlock()
	return cp
}

// AddSlot reserves one ordered slot before its provider call starts.
func (tm *TurnManager) AddSlot(chatID int64, token, key string, member, parentID int64, parents []int64, position float64, pending bool, meta storage.TurnMeta, origin, role string) bool {
	if token == "" || key == "" {
		return false
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	turn := tm.turnForTokenLocked(chatID, token)
	if turn == nil {
		return false
	}
	if slot := turn.index[key]; slot != nil {
		slot.Pending = pending
		slot.Meta = meta
		slot.Origin = origin
		slot.Role = role
		return true
	}
	slot := &Slot{
		Key: key, TmpID: tm.newTmpID(), Member: member, ParentID: parentID,
		Parents: append([]int64(nil), parents...), Reserved: position,
		Pending: pending, Meta: meta, Origin: origin, Role: role,
	}
	turn.Slots = append(turn.Slots, slot)
	turn.index[key] = slot
	if strings.HasPrefix(key, "universe:") {
		turn.activeUni = key
	}
	cs := tm.ensureLocked(chatID)
	tm.publishLocked(cs, "slot_start", SyncEventData{
		TurnID: slotTurnID(slot), TmpID: slot.TmpID, Slot: key,
		Member: member, TargetID: parentID, Position: position,
	})
	return true
}

// DropSlot removes a pending reservation that produced no reply. It is the one
// terminal emission point for a slot without a row: it publishes slot_error
// (when the slot recorded one) and then slot_remove. token == "" targets the
// live turn; settlement calls it after clearing the token. A committed slot is
// never dropped (its terminal is slot_complete).
func (tm *TurnManager) DropSlot(chatID int64, token, key string) {
	if key == "" {
		return
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return
	}
	turn := cs.turn
	if token != "" && turn.Token != token {
		return
	}
	slot := turn.index[key]
	if slot == nil || slot.Committed != 0 {
		return
	}
	tm.publishDropLocked(cs, slot)
	removeSlotLocked(turn, key)
}

// settleSlot is one uncommitted slot captured for settlement after tm.mu
// releases. Row writes happen outside the turn lock (lock order chat -> storage
// -> tm.mu).
type settleSlot struct {
	Key         string
	Member      int64
	Role        string
	Origin      string
	Text        string
	Summary     string
	CandidateID string
	Reserved    float64
	Meta        storage.TurnMeta
	Prompt      *storage.PromptMeta
	Errored     bool
}

// settleTake closes the live turn's token and classifies every uncommitted slot
// as a commit (non-blank selected text) or a drop (blank or errored). Dropped
// slots leave the buffer with their terminals; committed rows are written by the
// caller. token == "" settles the live turn; a mismatch is a no-op.
func (tm *TurnManager) settleTake(chatID int64, token string) ([]settleSlot, bool) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return nil, token == ""
	}
	turn := cs.turn
	if token != "" && turn.Token != token {
		return nil, false
	}
	turn.Token = ""
	commits := make([]settleSlot, 0, len(turn.Slots))
	dropped := make([]string, 0, len(turn.Slots))
	for _, slot := range turn.Slots {
		if slot.Committed != 0 {
			continue
		}
		slot.Pending = false
		text, summary, candidate := selectedCandidateView(slot)
		if slot.Error != "" || strings.TrimSpace(text) == "" {
			tm.publishDropLocked(cs, slot)
			dropped = append(dropped, slot.Key)
			continue
		}
		commits = append(commits, settleSlot{
			Key: slot.Key, Member: slot.Member, Role: slot.Role, Origin: slot.Origin,
			Text: text, Summary: summary, CandidateID: candidate,
			Reserved: slot.Reserved, Meta: slot.Meta, Prompt: slot.Prompt,
		})
	}
	for _, key := range dropped {
		removeSlotLocked(turn, key)
	}
	return commits, true
}

// settleCommit records the written row for one settled slot: slot_final, then
// turn_committed and slot_complete with the same payload CommitSlot publishes.
func (tm *TurnManager) settleCommit(chatID int64, s settleSlot, rowID int64) {
	if s.Key == "" || rowID == 0 {
		return
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	if cs.turn == nil {
		return
	}
	slot := cs.turn.index[s.Key]
	if slot == nil {
		return
	}
	candidate := ensureCandidate(slot)
	candidateID := s.CandidateID
	if candidateID == "" {
		candidateID = candidate.ID
	}
	tm.publishLocked(cs, "slot_final", SyncEventData{
		Slot: s.Key, Member: slot.Member, CandidateID: candidateID,
		Text: s.Text, Summary: s.Summary, Final: true,
	})
	slot.Committed = rowID
	slot.Pending = false
	slot.Reserved = s.Reserved
	slot.Error = ""
	slot.Code = ""
	candidate.Text = s.Text
	candidate.Summary = s.Summary
	tmp := slot.TmpID
	payload := SyncEventData{
		TurnID: strconv.FormatInt(rowID, 10), TmpID: tmp, Slot: s.Key,
		Member: slot.Member, TargetID: slot.ParentID, CommittedID: rowID,
		Position: s.Reserved, Text: s.Text,
	}
	tm.publishLocked(cs, "turn_committed", payload)
	tm.publishLocked(cs, "slot_complete", payload)
}

// SelectedCommitted reads the committed row id and selected candidate for one
// slot. The debounced selection flush uses it to write the coalesced value.
func (tm *TurnManager) SelectedCommitted(chatID int64, key string) (int64, Candidate, bool) {
	if key == "" {
		return 0, Candidate{}, false
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return 0, Candidate{}, false
	}
	slot := cs.turn.index[key]
	if slot == nil || slot.Committed == 0 {
		return 0, Candidate{}, false
	}
	return slot.Committed, selectedCandidate(slot), true
}

// publishDropLocked publishes the terminals for a slot that produced no row.
// Callers hold tm.mu.
func (tm *TurnManager) publishDropLocked(cs *chatSync, slot *Slot) {
	turnID := slotTurnID(slot)
	if slot.Error != "" || slot.Code != "" {
		tm.publishLocked(cs, "slot_error", SyncEventData{
			TurnID: turnID, Slot: slot.Key, Member: slot.Member,
			TargetID: slot.ParentID, Error: slot.Error, Code: slot.Code,
		})
	}
	tm.publishLocked(cs, "slot_remove", SyncEventData{
		TurnID: turnID, Slot: slot.Key, Member: slot.Member, TargetID: slot.ParentID,
	})
}

// removeSlotLocked deletes one slot and re-derives the active universe slot.
// Callers hold tm.mu.
func removeSlotLocked(turn *CurrentTurn, key string) {
	slots := turn.Slots[:0]
	for _, slot := range turn.Slots {
		if slot.Key != key {
			slots = append(slots, slot)
		}
	}
	turn.Slots = slots
	turn.reindex()
	if turn.activeUni == key {
		turn.activeUni = ""
		for _, slot := range turn.Slots {
			if strings.HasPrefix(slot.Key, "universe:") {
				turn.activeUni = slot.Key
			}
		}
	}
}

// CommitSlot records the committed chatlog row for one slot and pins its
// candidate text to the stored value.
func (tm *TurnManager) CommitSlot(chatID int64, key string, rowID int64, position float64, text string) {
	if key == "" || rowID == 0 {
		return
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	if cs.turn == nil {
		return
	}
	slot := cs.turn.index[key]
	if slot == nil {
		return
	}
	tmp := slot.TmpID
	slot.Committed = rowID
	slot.Pending = false
	slot.Reserved = position
	candidate := ensureCandidate(slot)
	candidate.Text = text
	payload := SyncEventData{
		TurnID: strconv.FormatInt(rowID, 10), TmpID: tmp, Slot: key,
		Member: slot.Member, TargetID: slot.ParentID, CommittedID: rowID,
		Position: position, Text: text,
	}
	tm.publishLocked(cs, "turn_committed", payload)
	tm.publishLocked(cs, "slot_complete", payload)
}

// DropTurn clears the in-memory frontier so the next snapshot derives the
// newest prompt from history. When a turn was live, the chat stream is told
// which slots moved to history.
func (tm *TurnManager) DropTurn(chatID int64) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return
	}
	turn := cs.turn
	cs.turn = nil
	tm.publishLocked(cs, "current_turn_closed", SyncEventData{
		AnchorID: turn.AnchorID, ParentID: turn.ParentID, Position: turn.Position,
		Slots: slotsToSync(turn.Slots),
	})
}

// EnsureDerived installs a history-derived frontier when no live turn exists.
// Swipes need a slot to attach candidates to; the snapshot already derives the
// same shape for a client that connects after a reload.
func (tm *TurnManager) EnsureDerived(chatID int64, turn *CurrentTurn) *CurrentTurn {
	if turn == nil || len(turn.Slots) == 0 {
		return nil
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	if cs.turn != nil {
		return cloneTurn(cs.turn)
	}
	turn.reindex()
	cs.turn = turn
	tm.publishLocked(cs, "current_turn_reset", SyncEventData{
		AnchorID: turn.AnchorID, ParentID: turn.ParentID, Position: turn.Position,
		Slots: slotsToSync(turn.Slots),
	})
	return cloneTurn(turn)
}

// AppendCommittedCandidate adds and selects a swipe candidate on an existing
// committed slot. The committed row id and reserved position are unchanged.
func (tm *TurnManager) AppendCommittedCandidate(chatID int64, key string, rowID int64, text, summary string, meta storage.TurnMeta, prompt *storage.PromptMeta) (int, int) {
	if key == "" || rowID == 0 {
		return 0, 0
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	slot := liveSlotLocked(cs.turn, key, rowID)
	if slot == nil {
		return 0, 0
	}
	slot.Committed = rowID
	slot.Pending = false
	slot.Meta = meta
	slot.Prompt = prompt
	candidateID := fmt.Sprintf("%s:%d:%d", key, len(slot.Candidates)+1, rowID)
	slot.Candidates = append(slot.Candidates, Candidate{
		ID: candidateID, Text: text, Summary: summary, Prompt: prompt,
	})
	slot.Index = len(slot.Candidates) - 1
	tm.publishLocked(cs, "slot_candidate_add", SyncEventData{
		TurnID: strconv.FormatInt(rowID, 10), Slot: key, Member: slot.Member,
		TargetID: slot.ParentID, CandidateID: candidateID, Text: text,
	})
	tm.publishLocked(cs, "slot_select", SyncEventData{
		TurnID: strconv.FormatInt(rowID, 10), Slot: key, Member: slot.Member,
		TargetID: slot.ParentID, CandidateID: candidateID,
	})
	return slot.Index, len(slot.Candidates)
}

// UpdateCommittedText replaces the selected candidate for an edited row. It
// also works when the server has no live frontier: the client's derived slot
// still receives the candidate by key.
func (tm *TurnManager) UpdateCommittedText(chatID int64, key string, rowID int64, text, summary string, meta storage.TurnMeta, prompt *storage.PromptMeta) {
	if key == "" || rowID == 0 {
		return
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	slot := liveSlotLocked(cs.turn, key, rowID)
	candidateID := fmt.Sprintf("db:%d", rowID)
	if slot != nil {
		candidate := ensureCandidate(slot)
		candidate.Text = text
		candidate.Summary = summary
		candidate.Prompt = prompt
		candidateID = candidate.ID
		slot.Committed = rowID
		slot.Pending = false
		slot.Meta = meta
		slot.Prompt = prompt
	}
	tm.publishLocked(cs, "slot_candidate_add", SyncEventData{
		TurnID: strconv.FormatInt(rowID, 10), Slot: key, CandidateID: candidateID,
		Text: text,
	})
	tm.publishLocked(cs, "slot_select", SyncEventData{
		TurnID: strconv.FormatInt(rowID, 10), Slot: key, CandidateID: candidateID,
	})
}

// SelectCandidate changes the selected candidate on one live slot.
func (tm *TurnManager) SelectCandidate(chatID int64, key, candidateID string) bool {
	if key == "" || candidateID == "" {
		return false
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return false
	}
	slot := cs.turn.index[key]
	if slot == nil {
		return false
	}
	for i, candidate := range slot.Candidates {
		if candidate.ID != candidateID {
			continue
		}
		slot.Index = i
		tm.publishLocked(cs, "slot_select", SyncEventData{
			TurnID: slotTurnID(slot), Slot: key, Member: slot.Member,
			TargetID: slot.ParentID, CandidateID: candidateID,
		})
		return true
	}
	return false
}

// Candidate returns one live candidate by id.
func (tm *TurnManager) Candidate(chatID int64, key, candidateID string) (Candidate, bool) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return Candidate{}, false
	}
	slot := cs.turn.index[key]
	if slot == nil {
		return Candidate{}, false
	}
	for _, candidate := range slot.Candidates {
		if candidate.ID == candidateID {
			return candidate, true
		}
	}
	return Candidate{}, false
}

// PeekCandidate reads one live candidate without mutating the buffer: whether
// it is selected, its index, the slot's candidate total, and the committed row
// id. Candidate delete uses it to decide the row consequence before the removal.
func (tm *TurnManager) PeekCandidate(chatID int64, key, candidateID string) (selected bool, index, total int, committed int64, ok bool) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return false, 0, 0, 0, false
	}
	slot := cs.turn.index[key]
	if slot == nil {
		return false, 0, 0, 0, false
	}
	for i, candidate := range slot.Candidates {
		if candidate.ID == candidateID {
			return slot.Index == i, i, len(slot.Candidates), slot.Committed, true
		}
	}
	return false, 0, 0, 0, false
}

// DeleteCandidate removes one live candidate and reindexes in the same lock
// section. It publishes exactly one event: a full current_turn_reset with a new
// seq when candidates remain, or the slot's slot_remove when the list empties.
// remaining reports whether the slot still has candidates; ok=false means the
// slot or candidate was unknown and nothing changed.
func (tm *TurnManager) DeleteCandidate(chatID int64, key, candidateID string) (index, total int, remaining, ok bool) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil {
		return 0, 0, false, false
	}
	turn := cs.turn
	slot := turn.index[key]
	if slot == nil {
		return 0, 0, false, false
	}
	removed := -1
	for i, candidate := range slot.Candidates {
		if candidate.ID == candidateID {
			removed = i
			break
		}
	}
	if removed < 0 {
		return 0, 0, false, false
	}
	slot.Candidates = append(slot.Candidates[:removed], slot.Candidates[removed+1:]...)
	if removed < slot.Index {
		slot.Index--
	}
	if len(slot.Candidates) == 0 {
		slot.Index = 0
		tm.publishDropLocked(cs, slot)
		removeSlotLocked(turn, key)
		return 0, 0, false, true
	}
	if slot.Index >= len(slot.Candidates) {
		slot.Index = len(slot.Candidates) - 1
	}
	tm.publishLocked(cs, "current_turn_reset", SyncEventData{
		AnchorID: turn.AnchorID, ParentID: turn.ParentID, Position: turn.Position,
		Slots: slotsToSync(turn.Slots),
	})
	return slot.Index, len(slot.Candidates), true, true
}

// PublishHistoryPatch sends one updated committed row to every client.
func (tm *TurnManager) PublishHistoryPatch(chatID int64, turn storage.ChatTurn) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	tm.publishLocked(cs, "history_patch", SyncEventData{Turn: &turn})
}

// PublishHistoryDelete sends removed row ids to every client.
func (tm *TurnManager) PublishHistoryDelete(chatID int64, ids ...int64) {
	if len(ids) == 0 {
		return
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	tm.publishLocked(cs, "history_delete", SyncEventData{IDs: ids})
}

// liveSlotLocked finds a slot by key or committed row id.
func liveSlotLocked(turn *CurrentTurn, key string, rowID int64) *Slot {
	if turn == nil {
		return nil
	}
	if slot := turn.index[key]; slot != nil {
		return slot
	}
	for _, slot := range turn.Slots {
		if slot.Committed == rowID {
			return slot
		}
	}
	return nil
}

// Observe folds one reply event into its slot and publishes the chat-wide
// event. Events for a stale token are ignored (the old stream may finish, but
// it no longer owns the current turn).
func (tm *TurnManager) Observe(chatID int64, token string, ev *ReplyEvent) {
	if ev == nil {
		return
	}
	tm.mu.Lock()
	defer tm.mu.Unlock()
	turn := tm.turnForTokenLocked(chatID, token)
	if turn == nil {
		return
	}
	key := ev.Slot
	if key == "" {
		key = slotKeyForMember(turn, ev.Member)
	}
	slot := turn.index[key]
	if slot == nil {
		return
	}
	ev.Slot = key
	cs := tm.ensureLocked(chatID)
	switch ev.Kind {
	case ReplyEventStart, ReplyEventPartyStart:
		slot.Pending = true
		ev.TurnID = slotTurnID(slot)
		ev.TmpID = slot.TmpID
		ev.CandidateID = candidateID(slot)
		ev.TargetID = slot.ParentID
		tm.publishLocked(cs, "slot_start", SyncEventData{
			TurnID: ev.TurnID, TmpID: slot.TmpID, Slot: key,
			Member: slot.Member, TargetID: slot.ParentID,
		})
	case ReplyEventDelta, ReplyEventPartyDelta:
		candidate := ensureCandidate(slot)
		candidate.Text += ev.Text
		ev.StreamSeq = slotStreamSeq(slot)
		ev.TurnID = slotTurnID(slot)
		ev.TmpID = slot.TmpID
		ev.CandidateID = candidateID(slot)
		ev.TargetID = slot.ParentID
		slot.Pending = true
		tm.publishLocked(cs, "stream_delta", SyncEventData{
			TurnID: ev.TurnID, TmpID: ev.TmpID, Slot: key, Member: slot.Member,
			TargetID: slot.ParentID, CandidateID: ev.CandidateID,
			StreamSeq: ev.StreamSeq, Text: ev.Text,
		})
	case ReplyEventReasoning, ReplyEventPartyReasoning:
		candidate := ensureCandidate(slot)
		candidate.Reasoning += ev.Text
		ev.TurnID = slotTurnID(slot)
		ev.TmpID = slot.TmpID
		ev.CandidateID = candidateID(slot)
		ev.TargetID = slot.ParentID
	case ReplyEventRetract, ReplyEventPartyRetract:
		candidate := ensureCandidate(slot)
		trimmed, removed := trimCandidate(candidate.Text, ev.Chars)
		candidate.Text = trimmed
		ev.StreamSeq = slotStreamSeq(slot)
		ev.TurnID = slotTurnID(slot)
		ev.TmpID = slot.TmpID
		ev.CandidateID = candidateID(slot)
		ev.TargetID = slot.ParentID
		ev.Text = removed
		tm.publishLocked(cs, "stream_retract", SyncEventData{
			TurnID: ev.TurnID, TmpID: ev.TmpID, Slot: key, Member: slot.Member,
			TargetID: slot.ParentID, CandidateID: ev.CandidateID,
			StreamSeq: ev.StreamSeq, Chars: ev.Chars, Text: removed,
		})
	case ReplyEventDone, ReplyEventPartyDone:
		candidate := ensureCandidate(slot)
		candidate.Text = ev.Text
		slot.Pending = false
		ev.Final = true
		ev.TurnID = slotTurnID(slot)
		ev.TmpID = slot.TmpID
		ev.CandidateID = candidateID(slot)
		ev.TargetID = slot.ParentID
		ev.StreamSeq = slotStreamSeq(slot)
		tm.publishLocked(cs, "slot_final", SyncEventData{
			TurnID: ev.TurnID, TmpID: ev.TmpID, Slot: key, Member: slot.Member,
			TargetID: slot.ParentID, CandidateID: ev.CandidateID,
			StreamSeq: ev.StreamSeq, Text: ev.Text, Final: true,
		})
	case ReplyEventError, ReplyEventPartyError:
		// The terminal pair is published by DropSlot, so the error is only
		// recorded here; settlement or the failure path drops the slot.
		if ev.Err != nil {
			slot.Error = ev.Err.Error()
			slot.Code = apperr.Code(ev.Err)
		}
		slot.Pending = false
		ev.TurnID = slotTurnID(slot)
		ev.TmpID = slot.TmpID
		ev.CandidateID = candidateID(slot)
		ev.TargetID = slot.ParentID
	}
}

func (tm *TurnManager) turnForTokenLocked(chatID int64, token string) *CurrentTurn {
	cs := tm.chats[chatID]
	if cs == nil || cs.turn == nil || token == "" || cs.turn.Token != token {
		return nil
	}
	return cs.turn
}

// publishLocked assigns seq and fans out without blocking. Callers hold tm.mu.
func (tm *TurnManager) publishLocked(cs *chatSync, name string, data any) {
	cs.seq++
	ev := SyncEvent{Seq: cs.seq, Name: name, Data: data}
	cs.events = append(cs.events, ev)
	if len(cs.events) > syncEventBuffer {
		cs.events = append([]SyncEvent(nil), cs.events[len(cs.events)-syncEventBuffer:]...)
	}
	for ch := range cs.subs {
		select {
		case ch <- ev:
		default:
			delete(cs.subs, ch)
			close(ch)
		}
	}
}

// SubscribeSync registers a live subscriber and returns its epoch/seq.
func (tm *TurnManager) subscribe(chatID int64) (int64, int64, <-chan SyncEvent, func()) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.ensureLocked(chatID)
	ch := make(chan SyncEvent, syncSubBuffer)
	cs.subs[ch] = struct{}{}
	cancel := func() {
		tm.mu.Lock()
		if set := cs.subs; set != nil {
			if _, ok := set[ch]; ok {
				delete(set, ch)
				close(ch)
			}
		}
		tm.mu.Unlock()
	}
	return cs.epoch, cs.seq, ch, cancel
}

// replay returns events after the cursor when the ring still covers them and
// the range contains no token deltas (reconnects resync by snapshot instead
// of replaying partial text).
func (tm *TurnManager) replay(chatID int64, after int64) ([]SyncEvent, bool) {
	tm.mu.Lock()
	defer tm.mu.Unlock()
	cs := tm.chats[chatID]
	if cs == nil || after < 0 || after > cs.seq {
		return nil, false
	}
	if after == cs.seq {
		return nil, true
	}
	if len(cs.events) == 0 {
		return nil, false
	}
	first := cs.events[0].Seq
	if after < first-1 {
		return nil, false
	}
	out := make([]SyncEvent, 0, cs.seq-after)
	for _, ev := range cs.events {
		if ev.Seq <= after {
			continue
		}
		switch ev.Name {
		case "stream_delta", "stream_retract":
			return nil, false
		}
		out = append(out, ev)
	}
	return out, true
}

// ClearChat drops the chat's turn and subscribers; the next access allocates
// a new epoch, so an old client forces a snapshot.
func (tm *TurnManager) ClearChat(chatID int64) {
	tm.mu.Lock()
	cs := tm.chats[chatID]
	if cs != nil {
		for ch := range cs.subs {
			delete(cs.subs, ch)
			close(ch)
		}
	}
	delete(tm.chats, chatID)
	tm.mu.Unlock()
}

func (tm *TurnManager) closeAll() {
	tm.mu.Lock()
	for chatID, cs := range tm.chats {
		for ch := range cs.subs {
			delete(cs.subs, ch)
			close(ch)
		}
		delete(tm.chats, chatID)
	}
	tm.mu.Unlock()
}

func (tm *TurnManager) newTmpID() string {
	return fmt.Sprintf("TMP_%d", tm.tmpSeq.Add(1))
}

// slotKeyForMember maps legacy stream members to stable slot keys.
func slotKeyForMember(turn *CurrentTurn, member int64) string {
	switch {
	case member > 0:
		return fmt.Sprintf("party:%d", member)
	case member == StreamUniverseReaction:
		if turn != nil && turn.activeUni != "" {
			return turn.activeUni
		}
		return "universe:1"
	case member == StreamPartyGroup:
		return "party:group"
	default:
		return "main"
	}
}

// slotLegacyKey maps a stored turn to its stable current-turn slot key.
func slotLegacyKey(t storage.ChatTurn) string {
	if t.Meta.Slot != "" {
		return t.Meta.Slot
	}
	return defaultSlot(t)
}

func ensureCandidate(slot *Slot) *Candidate {
	if len(slot.Candidates) == 0 {
		slot.Candidates = []Candidate{{ID: candidateID(slot)}}
		slot.Index = 0
	}
	if slot.Index < 0 || slot.Index >= len(slot.Candidates) {
		slot.Index = 0
	}
	return &slot.Candidates[slot.Index]
}

// selectedCandidate returns the slot's selected candidate (index fallback to
// the first one, blank when the slot has none).
func selectedCandidate(slot *Slot) Candidate {
	if len(slot.Candidates) == 0 {
		return Candidate{}
	}
	idx := slot.Index
	if idx < 0 || idx >= len(slot.Candidates) {
		idx = 0
	}
	return slot.Candidates[idx]
}

func selectedCandidateView(slot *Slot) (text, summary, candidateID string) {
	candidate := selectedCandidate(slot)
	return candidate.Text, candidate.Summary, candidate.ID
}

func candidateID(slot *Slot) string {
	return slot.Key + ":0"
}

func slotTurnID(slot *Slot) string {
	if slot.Committed != 0 {
		return strconv.FormatInt(slot.Committed, 10)
	}
	return slot.TmpID
}

// slotStreamSeq advances the per-candidate monotonic delta/retract counter.
func slotStreamSeq(slot *Slot) int64 {
	slot.streamSeq++
	return slot.streamSeq
}

func trimCandidate(text string, chars int) (string, string) {
	if chars <= 0 {
		return text, ""
	}
	runes := []rune(text)
	if chars >= len(runes) {
		return "", string(runes)
	}
	return string(runes[:len(runes)-chars]), string(runes[len(runes)-chars:])
}

// slotsToSync converts the live slot list to the snapshot view.
func slotsToSync(slots []*Slot) []SyncSlot {
	out := make([]SyncSlot, 0, len(slots))
	for _, slot := range slots {
		candidates := make([]SyncCandidate, 0, len(slot.Candidates))
		for _, c := range slot.Candidates {
			candidates = append(candidates, SyncCandidate{
				ID: c.ID, Text: c.Text, Reasoning: c.Reasoning,
				Summary: c.Summary, Dirty: c.Dirty,
			})
		}
		out = append(out, SyncSlot{
			Key: slot.Key, TmpID: slot.TmpID, Member: slot.Member,
			ParentID: slot.ParentID, Parents: append([]int64(nil), slot.Parents...),
			Candidates: candidates, Index: slot.Index, Committed: slot.Committed,
			Reserved: slot.Reserved, Pending: slot.Pending, Locked: slot.Locked,
			JobID: slot.JobID, Error: slot.Error,
		})
	}
	return out
}

// SyncSlot is the JSON view of one current-turn slot.
type SyncSlot struct {
	Key        string          `json:"key"`
	TmpID      string          `json:"tmp_id,omitempty"`
	Member     int64           `json:"member,omitempty"`
	ParentID   int64           `json:"target_id,omitempty"`
	Parents    []int64         `json:"target_ids,omitempty"`
	Candidates []SyncCandidate `json:"candidates"`
	Index      int             `json:"index"`
	Committed  int64           `json:"committed"`
	Reserved   float64         `json:"position,omitempty"`
	Pending    bool            `json:"pending"`
	Locked     bool            `json:"locked,omitempty"`
	JobID      string          `json:"job_id,omitempty"`
	Error      string          `json:"error,omitempty"`
}

// SyncCandidate is the JSON view of one candidate.
type SyncCandidate struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Reasoning string `json:"reasoning,omitempty"`
	Summary   string `json:"summary,omitempty"`
	Dirty     bool   `json:"dirty,omitempty"`
}
