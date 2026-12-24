package chat

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Stage is an exported snapshot of one in-memory stage slot in a chat's turn
// overlay (reservation position, optional bound row, candidates, selection).
type Stage struct {
	ChatID      string   `json:"chat_id,omitempty"`
	Stage       string   `json:"stage"`
	Position    int64    `json:"position"`
	RowID       string   `json:"row_id,omitempty"`
	RowRevision int64    `json:"row_revision,omitempty"`
	Candidates  []string `json:"candidates,omitempty"`
	Selected    int      `json:"selected"`
	Dirty       bool     `json:"dirty,omitempty"`
}

// StageCommitInput is the final settlement input for a stage.
type StageCommitInput struct {
	Text     string
	Role     string
	Author   string
	MemberID string
	Origin   string
	Meta     RowMeta
}

// LiveAction identifies the generation action currently registered on a chat
// for live-action guards (one live action per chat).
type LiveAction struct {
	ID    string `json:"action_id"`
	JobID string `json:"job_id"`
	Kind  string `json:"kind"`
}

type stageState struct {
	stage       string
	position    int64
	rowID       string
	rowRevision int64
	candidates  []string
	selected    int
	dirty       bool
}

type chatOverlay struct {
	stages   map[string]*stageState
	timer    *time.Timer
	timerGen uint64
}

func (ov *chatOverlay) hasDirty() bool {
	if ov == nil {
		return false
	}
	for _, st := range ov.stages {
		if st.dirty && st.rowID != "" {
			return true
		}
	}
	return false
}

func (m *Manager) snapshotStageLocked(chatID string, st *stageState) Stage {
	cands := append([]string(nil), st.candidates...)
	return Stage{
		ChatID:      chatID,
		Stage:       st.stage,
		Position:    st.position,
		RowID:       st.rowID,
		RowRevision: st.rowRevision,
		Candidates:  cands,
		Selected:    st.selected,
		Dirty:       st.dirty,
	}
}

func (m *Manager) ensureOverlayLocked(chatID string) *chatOverlay {
	ov := m.overlays[chatID]
	if ov == nil {
		ov = &chatOverlay{stages: make(map[string]*stageState)}
		m.overlays[chatID] = ov
	}
	if ov.stages == nil {
		ov.stages = make(map[string]*stageState)
	}
	return ov
}

// W5 action runner contract: one live action per chat is registered with
// BeginLiveAction before any guarded mutation, released with ReleaseLiveAction
// when the action ends, and the owning action's own writes (row edits, deletes,
// moves, selections, operations) carry WithActionOwner(ctx, actionID) so live
// guards allow them while refusing other callers. W5 never writes overlay state
// directly; it uses the manager's stage/reservation helpers.

// WithActionOwner marks ctx as issued by actionID so live-action guards allow
// the owning action's own mutations while refusing other callers.
func WithActionOwner(ctx context.Context, actionID string) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, actionOwnerKey{}, actionID)
}

type actionOwnerKey struct{}

func actionOwnerFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if v, ok := ctx.Value(actionOwnerKey{}).(string); ok {
		return v
	}
	return ""
}

func liveConflict(live LiveAction) error {
	msg := fmt.Sprintf("chat has a live action %q (job %q)", live.ID, live.JobID)
	return apperr.New(apperr.CodeConflict, msg, map[string]any{
		"action_id": live.ID,
		"job_id":    live.JobID,
		"kind":      live.Kind,
	})
}

func (m *Manager) checkLiveAction(ctx context.Context, chatID string) error {
	m.mu.Lock()
	live, ok := m.live[chatID]
	m.mu.Unlock()
	if !ok {
		return nil
	}
	if owner := actionOwnerFromContext(ctx); owner != "" && owner == live.ID {
		return nil
	}
	return liveConflict(live)
}

// BeginLiveAction registers the active action/job for a chat. It flushes
// pending selections (new-generation start), refuses a conflicting live action
// with 409 naming the active action/job, and is idempotent for the same action
// id.
func (m *Manager) BeginLiveAction(ctx context.Context, chatID string, action LiveAction) error {
	action.ID = strings.TrimSpace(action.ID)
	if action.ID == "" {
		return apperr.Validation("invalid live action", "action_id is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	m.mu.Lock()
	defer m.mu.Unlock()
	if existing, ok := m.live[chatID]; ok {
		if existing.ID == action.ID {
			return nil
		}
		return liveConflict(existing)
	}
	if m.closed {
		return apperr.Busy("chat manager is closed")
	}
	m.live[chatID] = action
	return nil
}

// ReleaseLiveAction clears the registered live action for a chat. It is
// idempotent; when actionID is non-empty only a matching registration is
// removed.
func (m *Manager) ReleaseLiveAction(chatID, actionID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	existing, ok := m.live[chatID]
	if !ok {
		return
	}
	if actionID != "" && existing.ID != strings.TrimSpace(actionID) {
		return
	}
	delete(m.live, chatID)
}

// LiveActionState returns the currently registered live action for a chat.
func (m *Manager) LiveActionState(chatID string) (LiveAction, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	live, ok := m.live[chatID]
	return live, ok
}

func (m *Manager) scheduleFlushLocked(chatID string, ov *chatOverlay) {
	ov.timerGen++
	gen := ov.timerGen
	if ov.timer != nil {
		ov.timer.Stop()
	}
	ov.timer = time.AfterFunc(m.debounce, func() {
		m.mu.Lock()
		if m.closed {
			m.mu.Unlock()
			return
		}
		cur := m.overlays[chatID]
		if cur != ov || cur.timerGen != gen {
			m.mu.Unlock()
			return
		}
		cur.timer = nil
		m.mu.Unlock()
		_ = m.flushPendingChat(context.Background(), chatID, false)
	})
}

// ReserveStage reserves an in-memory overlay stage slot at position before a
// provider call starts. Positions colliding with committed rows or another
// stage reservation return 409 conflict details. Re-reserving an existing stage
// name replaces its slot (resetting candidates/selection).
func (m *Manager) ReserveStage(ctx context.Context, chatID, stage string, position int64) (Stage, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Stage{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return Stage{}, ferr
	}
	pending = flushed
	return m.reserveStageHeld(ctx, sess, chatID, stage, position)
}

// validateStageSlot validates a stage name and reserved position the same way
// for ReserveStage and BeginSend.
func validateStageSlot(stage string, position int64) error {
	if strings.TrimSpace(stage) == "" {
		return apperr.Validation("invalid stage reservation", "stage is required")
	}
	if position < 0 {
		return apperr.Validation("invalid stage reservation", "position must be >= 0")
	}
	if position > maxPosition {
		return apperr.Validation("invalid stage reservation", "position overflow")
	}
	return nil
}

// stagePositionConflict builds the typed conflict for a reserved stage
// position occupied by committed rows or another registered position source.
// Chat-row collisions carry existing_row; other sources carry the typed
// existing_source detail (PositionConflictDetailSource).
func stagePositionConflict(position int64, source, rowID string) error {
	details := map[string]any{"position": position}
	if source == chatRowSourceName {
		details["existing_row"] = rowID
	} else {
		details[PositionConflictDetailSource] = source
	}
	return apperr.New(apperr.CodeConflict, "stage position unavailable", details)
}

// ensureStagePositionFreeTx reports the reserveStageHeld conflict when a
// committed row or registered position source occupies position.
func (m *Manager) ensureStagePositionFreeTx(ctx context.Context, tx storage.Tx, position int64) error {
	source, rowID, occupied, err := m.occupiedPositionTx(ctx, tx, position)
	if err != nil {
		return err
	}
	if occupied {
		return stagePositionConflict(position, source, rowID)
	}
	return nil
}

// reserveStageOverlay installs a fresh, unbound reservation for stage at
// position in the in-memory overlay. Re-reserving an existing stage name
// replaces its slot (resetting candidates/selection). It checks closed state
// and collisions with other overlay stages, and returns a restore closure that
// reverts the overlay entry to its prior state (used when the surrounding
// transaction fails).
func (m *Manager) reserveStageOverlay(chatID, stage string, position int64) (Stage, func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Stage{}, nil, apperr.Busy("chat manager is closed")
	}
	if ov := m.overlays[chatID]; ov != nil {
		for otherStage, other := range ov.stages {
			if otherStage == stage {
				continue
			}
			if other.position == position {
				return Stage{}, nil, apperr.New(apperr.CodeConflict, "stage position already reserved", map[string]any{
					"position": position,
					"stage":    otherStage,
				})
			}
		}
	}
	ov := m.ensureOverlayLocked(chatID)
	prev, hadPrev := ov.stages[stage]
	st := &stageState{stage: stage, position: position, selected: -1}
	ov.stages[stage] = st
	restore := func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		cur := m.overlays[chatID]
		if cur == nil || cur.stages[stage] != st {
			return
		}
		if hadPrev {
			cur.stages[stage] = prev
		} else {
			delete(cur.stages, stage)
		}
		if !cur.hasDirty() && cur.timer != nil {
			cur.timer.Stop()
			cur.timer = nil
		}
		if len(cur.stages) == 0 && cur.timer == nil {
			delete(m.overlays, chatID)
		}
	}
	return m.snapshotStageLocked(chatID, st), restore, nil
}

// reserveStageHeld performs the reservation while the caller holds the chat
// session lock. Committed positions occupied by chat rows or any other
// registered position source conflict: chat-row collisions carry the
// existing_row detail; collisions on other sources carry the typed
// existing_source detail (PositionConflictDetailSource).
func (m *Manager) reserveStageHeld(ctx context.Context, sess *Session, chatID, stage string, position int64) (Stage, error) {
	stage = strings.TrimSpace(stage)
	if err := validateStageSlot(stage, position); err != nil {
		return Stage{}, err
	}
	err := sess.DB.Read(ctx, func(tx storage.Tx) error {
		return m.ensureStagePositionFreeTx(ctx, tx, position)
	})
	if err != nil {
		return Stage{}, err
	}
	snap, _, err := m.reserveStageOverlay(chatID, stage, position)
	return snap, err
}

// BindStageRow binds a reserved stage slot to an existing committed row for
// selection edits (R1) and records the row revision used for stale-flush
// detection. Pending dirty selections flush before rebinding.
func (m *Manager) BindStageRow(ctx context.Context, chatID, stage, rowID string) (Stage, error) {
	stage = strings.TrimSpace(stage)
	rowID = strings.TrimSpace(rowID)
	if stage == "" {
		return Stage{}, apperr.Validation("invalid stage binding", "stage is required")
	}
	if rowID == "" {
		return Stage{}, apperr.Validation("invalid stage binding", "row_id is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Stage{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return Stage{}, ferr
	}
	pending = flushed
	var row Row
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		var gerr error
		row, gerr = m.getRowTx(ctx, tx, rowID)
		return gerr
	})
	if err != nil {
		return Stage{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Stage{}, apperr.Busy("chat manager is closed")
	}
	ov := m.ensureOverlayLocked(chatID)
	for otherStage, other := range ov.stages {
		if otherStage == stage {
			continue
		}
		if other.position == row.Position {
			return Stage{}, apperr.New(apperr.CodeConflict, "stage position already reserved", map[string]any{
				"position": row.Position,
				"stage":    otherStage,
			})
		}
	}
	st := ov.stages[stage]
	if st == nil {
		st = &stageState{stage: stage, selected: -1}
		ov.stages[stage] = st
	}
	st.position = row.Position
	st.rowID = row.ID
	st.rowRevision = row.Revision
	st.dirty = false
	return m.snapshotStageLocked(chatID, st), nil
}

// AddStageCandidate appends one candidate text to a reserved stage. The first
// candidate becomes selected (index 0) without marking a dirty selection. It
// serializes through the chat session lock; a missing chat or data file returns
// typed NotFound without creating files.
func (m *Manager) AddStageCandidate(ctx context.Context, chatID, stage, text string) (Stage, error) {
	stage = strings.TrimSpace(stage)
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Stage{}, err
	}
	defer sess.Release()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Stage{}, apperr.Busy("chat manager is closed")
	}
	ov := m.overlays[chatID]
	if ov == nil {
		return Stage{}, apperr.NotFound("stage not found")
	}
	st := ov.stages[stage]
	if st == nil {
		return Stage{}, apperr.NotFound("stage not found")
	}
	st.candidates = append(st.candidates, text)
	if st.selected < 0 {
		st.selected = 0
	}
	return m.snapshotStageLocked(chatID, st), nil
}

// SelectStageCandidate implements R1 candidate selection: it selects index
// without deleting any rows and schedules a debounced selection flush when the
// stage is bound to a row. Selection refuses while a live action covers the
// chat (unless ctx carries WithActionOwner for that action).
func (m *Manager) SelectStageCandidate(ctx context.Context, chatID, stage string, index int) (Stage, error) {
	stage = strings.TrimSpace(stage)
	if stage == "" {
		return Stage{}, apperr.Validation("invalid stage selection", "stage is required")
	}
	if index < 0 {
		return Stage{}, apperr.Validation("invalid stage selection", "candidate index must be >= 0")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Stage{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Stage{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil {
		return Stage{}, apperr.NotFound("stage not found")
	}
	st := ov.stages[stage]
	if st == nil {
		return Stage{}, apperr.NotFound("stage not found")
	}
	if index >= len(st.candidates) {
		return Stage{}, apperr.Validation("invalid stage selection", "candidate index out of range")
	}
	st.selected = index
	if st.rowID != "" {
		st.dirty = true
		m.scheduleFlushLocked(chatID, ov)
	}
	return m.snapshotStageLocked(chatID, st), nil
}

// RemoveStageCandidate implements R6 candidate removal: it removes one
// candidate and adjusts the selected index (removing the selected candidate
// selects the neighbor at the same index or the new last candidate; removing a
// prior candidate shifts selection left without re-flushing). When the selected
// candidate text changes on a row-bound stage a debounced flush is scheduled.
// It refuses while a live action covers the chat.
func (m *Manager) RemoveStageCandidate(ctx context.Context, chatID, stage string, index int) (Stage, error) {
	stage = strings.TrimSpace(stage)
	if stage == "" {
		return Stage{}, apperr.Validation("invalid stage candidate removal", "stage is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Stage{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return Stage{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil {
		return Stage{}, apperr.NotFound("stage not found")
	}
	st := ov.stages[stage]
	if st == nil {
		return Stage{}, apperr.NotFound("stage not found")
	}
	if index < 0 || index >= len(st.candidates) {
		return Stage{}, apperr.Validation("invalid stage candidate removal", "candidate index out of range")
	}
	oldSelected := st.selected
	oldSelectedText := ""
	if oldSelected >= 0 && oldSelected < len(st.candidates) {
		oldSelectedText = st.candidates[oldSelected]
	}
	st.candidates = append(st.candidates[:index], st.candidates[index+1:]...)
	if len(st.candidates) == 0 {
		st.selected = -1
		st.dirty = false
	} else if oldSelected == index {
		if index >= len(st.candidates) {
			st.selected = len(st.candidates) - 1
		} else {
			st.selected = index
		}
	} else if oldSelected > index {
		st.selected = oldSelected - 1
	}
	if st.selected >= 0 && st.candidates[st.selected] != oldSelectedText && st.rowID != "" {
		st.dirty = true
		m.scheduleFlushLocked(chatID, ov)
	}
	return m.snapshotStageLocked(chatID, st), nil
}

// StageState returns a snapshot of one in-memory stage (false when absent).
func (m *Manager) StageState(chatID, stage string) (Stage, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil {
		return Stage{}, false
	}
	st := ov.stages[strings.TrimSpace(stage)]
	if st == nil {
		return Stage{}, false
	}
	return m.snapshotStageLocked(chatID, st), true
}

// DropStage removes a stage reservation/record without writing a row. It is
// idempotent and serializes through the chat session lock; a missing chat or
// data file drops any stale in-memory stage state and returns nil.
func (m *Manager) DropStage(ctx context.Context, chatID, stage string) error {
	return m.DropStages(ctx, chatID, stage)
}

// DropStages removes the named stage reservations/records without writing rows.
// It is the explicit multi-stage cleanup helper for W5 action runners; unknown
// names and duplicates are no-ops. It serializes through the chat session lock
// like other overlay mutations; a missing chat or data file drops stale
// in-memory state and returns nil (idempotent cleanup). A closed manager
// returns apperr.Busy.
func (m *Manager) DropStages(ctx context.Context, chatID string, stages ...string) error {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return err
		}
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			m.dropStageStates(chatID, stages)
			return nil
		}
		return err
	}
	defer sess.Release()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return apperr.Busy("chat manager is closed")
	}
	m.dropStageStatesLocked(chatID, stages)
	return nil
}

// Stages returns snapshots of every in-memory stage for one chat, sorted by
// position ascending then stage name ascending (deterministic). Absent chats
// return an empty slice.
func (m *Manager) Stages(chatID string) []Stage {
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil || len(ov.stages) == 0 {
		return []Stage{}
	}
	out := make([]Stage, 0, len(ov.stages))
	for _, st := range ov.stages {
		out = append(out, m.snapshotStageLocked(chatID, st))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Position != out[j].Position {
			return out[i].Position < out[j].Position
		}
		return out[i].Stage < out[j].Stage
	})
	return out
}

func (m *Manager) dropStageStates(chatID string, stages []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.dropStageStatesLocked(chatID, stages)
}

func (m *Manager) dropStageStatesLocked(chatID string, stages []string) {
	ov := m.overlays[chatID]
	if ov == nil {
		return
	}
	for _, stage := range stages {
		delete(ov.stages, strings.TrimSpace(stage))
	}
	if len(ov.stages) == 0 && ov.timer == nil {
		delete(m.overlays, chatID)
	}
}

// SettleStage commits/settles the final text of a reserved stage at its
// reserved position. Empty text drops the placeholder without creating a row
// (and removes an unbound stage record); for a row-bound stage an empty
// settlement clears pending selection and leaves the row untouched. Non-empty
// text creates a row (or edits the bound row with revision CAS), maintains FTS
// and leases in the same transaction, keeps the stage's candidates (ensuring
// the final text is selected), and publishes appended/edited change. CommitStage
// is the identical completion-name alias.
func (m *Manager) SettleStage(ctx context.Context, chatID, stage string, in StageCommitInput) (Row, bool, error) {
	stage = strings.TrimSpace(stage)
	if stage == "" {
		return Row{}, false, apperr.Validation("invalid stage settlement", "stage is required")
	}
	role := in.Role
	if role == "" {
		role = "assistant"
	}
	if err := validateRowFields(role, in.Origin, in.Meta); err != nil {
		return Row{}, false, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Row{}, false, err
	}
	released := false
	release := func() {
		if !released {
			released = true
			sess.Release()
		}
	}
	var pending []scroll.Change
	defer func() {
		release()
		m.publishChanges(pending)
	}()
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return Row{}, false, ferr
	}
	pending = flushed

	empty := strings.TrimSpace(in.Text) == ""

	var (
		position    int64
		rowID       string
		rowRevision int64
	)
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Row{}, false, apperr.Busy("chat manager is closed")
	}
	ov := m.overlays[chatID]
	if ov == nil {
		m.mu.Unlock()
		return Row{}, false, apperr.Validation("invalid stage settlement", "stage is not reserved")
	}
	st := ov.stages[stage]
	if st == nil {
		m.mu.Unlock()
		return Row{}, false, apperr.Validation("invalid stage settlement", "stage is not reserved")
	}
	if empty {
		if st.rowID == "" {
			delete(ov.stages, stage)
			if len(ov.stages) == 0 && ov.timer == nil {
				delete(m.overlays, chatID)
			}
		} else {
			st.dirty = false
		}
		m.mu.Unlock()
		return Row{}, false, nil
	}
	position = st.position
	rowID = st.rowID
	rowRevision = st.rowRevision
	m.mu.Unlock()

	now := m.nowMs()
	var (
		out     Row
		created bool
	)
	txErr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		if rowID != "" {
			updated, err := m.editRowTx(ctx, tx, rowID, rowRevision, in.Text, now)
			if err != nil {
				return err
			}
			derived, err := m.deriveRowTx(ctx, tx, updated.ID)
			if err != nil {
				return err
			}
			out = derived
			created = false
			return nil
		}
		row := Row{
			ID:        library.NewID(),
			Position:  position,
			Role:      role,
			Author:    in.Author,
			MemberID:  in.MemberID,
			Text:      in.Text,
			Origin:    in.Origin,
			Meta:      in.Meta,
			CreatedAt: now,
			UpdatedAt: now,
			Revision:  1,
		}
		if err := m.insertRowTx(ctx, tx, row); err != nil {
			return err
		}
		derived, err := m.deriveRowTx(ctx, tx, row.ID)
		if err != nil {
			return err
		}
		out = derived
		created = true
		return nil
	})
	if txErr != nil {
		return Row{}, false, txErr
	}

	m.mu.Lock()
	if cur := m.overlays[chatID]; cur != nil {
		if st := cur.stages[stage]; st != nil {
			st.position = out.Position
			st.rowID = out.ID
			st.rowRevision = out.Revision
			st.dirty = false
			selected := -1
			for i, cand := range st.candidates {
				if cand == out.Text {
					selected = i
					break
				}
			}
			if selected < 0 {
				st.candidates = append(st.candidates, out.Text)
				selected = len(st.candidates) - 1
			}
			st.selected = selected
		}
		if !cur.hasDirty() && cur.timer != nil {
			cur.timer.Stop()
			cur.timer = nil
		}
	}
	m.mu.Unlock()

	release()
	m.publishChanges(pending)
	pending = nil

	var change scroll.Change
	if created {
		change = scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: out.ID}
	} else {
		change = scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: out.ID, RefID: out.ID}
	}
	m.publish(change)
	return out, true, nil
}

// CommitStage is the completion-name alias for SettleStage.
func (m *Manager) CommitStage(ctx context.Context, chatID, stage string, in StageCommitInput) (Row, bool, error) {
	return m.SettleStage(ctx, chatID, stage, in)
}

// stagesForRows copies the overlay stages bound to any of rowIDs so a
// regenerate can seed their candidates onto the replacement stages, or rebind
// them when it commits nothing.
func (m *Manager) stagesForRows(chatID string, rowIDs []string) []stageState {
	ids := make(map[string]bool, len(rowIDs))
	for _, id := range rowIDs {
		ids[id] = true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil {
		return nil
	}
	var out []stageState
	for _, st := range ov.stages {
		if st.rowID == "" || !ids[st.rowID] {
			continue
		}
		cp := *st
		cp.candidates = append([]string(nil), st.candidates...)
		out = append(out, cp)
	}
	return out
}

// restoreStages rebinds stages captured by stagesForRows. A stage name that is
// in use again keeps its current record.
func (m *Manager) restoreStages(chatID string, stages []stageState) {
	if len(stages) == 0 {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	ov := m.ensureOverlayLocked(chatID)
	for i := range stages {
		st := stages[i]
		if _, used := ov.stages[st.stage]; !used {
			ov.stages[st.stage] = &st
		}
	}
}

// holdPositions keeps the positions of rows deleted by a running regenerate
// out of history allocation; releaseHeldPositions ends the hold. One text
// operation runs per chat, so one hold per chat suffices.
func (m *Manager) holdPositions(chatID string, rows []Row) {
	held := make([]int64, 0, len(rows))
	for _, row := range rows {
		held = append(held, row.Position)
	}
	m.mu.Lock()
	m.held[chatID] = held
	m.mu.Unlock()
}

func (m *Manager) releaseHeldPositions(chatID string) {
	m.mu.Lock()
	delete(m.held, chatID)
	m.mu.Unlock()
}

// dropStagesForRows removes overlay stage records bound to deleted row ids.
func (m *Manager) dropStagesForRows(chatID string, rowIDs []string) {
	if len(rowIDs) == 0 {
		return
	}
	ids := make(map[string]bool, len(rowIDs))
	for _, id := range rowIDs {
		ids[id] = true
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil {
		return
	}
	for name, st := range ov.stages {
		if st.rowID != "" && ids[st.rowID] {
			delete(ov.stages, name)
		}
	}
	if !ov.hasDirty() && ov.timer != nil {
		ov.timer.Stop()
		ov.timer = nil
	}
	if len(ov.stages) == 0 && ov.timer == nil {
		delete(m.overlays, chatID)
	}
}

// dropChatOverlay removes all in-memory overlay and live-action state for a
// chat (used on chat delete/cleanup).
func (m *Manager) dropChatOverlay(chatID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ov := m.overlays[chatID]; ov != nil {
		if ov.timer != nil {
			ov.timer.Stop()
			ov.timer = nil
		}
		delete(m.overlays, chatID)
	}
	delete(m.live, chatID)
}

// FlushSelections synchronously flushes pending candidate selections for one
// chat through its session lock. Stale selections (row missing or text
// edited) are dropped without error.
func (m *Manager) FlushSelections(ctx context.Context, chatID string) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	return nil
}

// flushPendingChat serializes a pending selection flush through the chat
// session lock. It is a no-op when the chat has no dirty selections.
func (m *Manager) flushPendingChat(ctx context.Context, chatID string, allowClosed bool) error {
	m.mu.Lock()
	ov := m.overlays[chatID]
	need := ov != nil && ov.hasDirty() && (allowClosed || !m.closed)
	m.mu.Unlock()
	if !need {
		return nil
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			// Deleted chat: drop stale in-memory overlay state.
			m.dropChatOverlay(chatID)
			return nil
		}
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	return nil
}

type flushPlan struct {
	st                *stageState
	rowID             string
	rowRevision       int64
	text              string
	candidates        []string
	hasText           bool
	rowMissing        bool
	hasRevisionUpdate bool
	newRevision       int64
	change            *scroll.Change
}

// flushDirtyWithSession flushes every dirty stage of one chat inside the
// caller's session lock. Plans are copied under m.mu, the transaction runs
// without m.mu, and post-commit stage state is applied under m.mu. Selections
// are written with revision CAS; stale selections (row missing/text edited) are
// dropped. It returns the committed change notifications and NEVER publishes;
// callers hold sess across the flush and must release it before publishing
// (use releaseAndPublish/publishChanges). No-op flushes return nil changes.
func (m *Manager) flushDirtyWithSession(ctx context.Context, sess *Session, chatID string) ([]scroll.Change, error) {
	if sess == nil {
		return nil, nil
	}
	m.mu.Lock()
	ov := m.overlays[chatID]
	if ov == nil {
		m.mu.Unlock()
		return nil, nil
	}
	plans := make([]flushPlan, 0)
	for _, st := range ov.stages {
		if !st.dirty || st.rowID == "" {
			continue
		}
		p := flushPlan{st: st, rowID: st.rowID, rowRevision: st.rowRevision, candidates: slices.Clone(st.candidates)}
		if st.selected >= 0 && st.selected < len(st.candidates) {
			p.text = st.candidates[st.selected]
			p.hasText = true
		}
		plans = append(plans, p)
	}
	if len(plans) == 0 {
		if ov.timer != nil {
			ov.timer.Stop()
			ov.timer = nil
		}
		m.mu.Unlock()
		return nil, nil
	}
	m.mu.Unlock()

	now := m.nowMs()
	err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		for i := range plans {
			p := &plans[i]
			current, gerr := m.getRowTx(ctx, tx, p.rowID)
			if gerr != nil {
				if apperr.Is(gerr, apperr.CodeNotFound) {
					p.rowMissing = true
					continue
				}
				return gerr
			}
			// The row also changes revision when its summary, compressed text,
			// or position changes, so a selection is stale only when the text
			// is no longer one of the stage's candidates.
			if current.Revision != p.rowRevision && !slices.Contains(p.candidates, current.Text) {
				p.hasRevisionUpdate = true
				p.newRevision = current.Revision
				continue
			}
			if !p.hasText {
				continue
			}
			updated, eerr := m.editRowTx(ctx, tx, p.rowID, current.Revision, p.text, now)
			if eerr != nil {
				if apperr.Is(eerr, apperr.CodeConflict) {
					continue
				}
				return eerr
			}
			p.hasRevisionUpdate = true
			p.newRevision = updated.Revision
			change := scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: updated.ID, RefID: updated.ID}
			p.change = &change
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	var changes []scroll.Change
	m.mu.Lock()
	if cur := m.overlays[chatID]; cur != nil {
		for i := range plans {
			p := &plans[i]
			if cur.stages[p.st.stage] != p.st {
				continue
			}
			p.st.dirty = false
			if p.rowMissing {
				p.st.rowID = ""
				p.st.rowRevision = 0
			}
			if p.hasRevisionUpdate {
				p.st.rowRevision = p.newRevision
			}
			if p.change != nil {
				changes = append(changes, *p.change)
			}
		}
		if !cur.hasDirty() && cur.timer != nil {
			cur.timer.Stop()
			cur.timer = nil
		}
	}
	m.mu.Unlock()
	return changes, nil
}

// publishChanges publishes committed change notifications in order. Callers
// invoke it only after releasing the chat session that guarded the writes.
func (m *Manager) publishChanges(changes []scroll.Change) {
	for _, change := range changes {
		m.publish(change)
	}
}

// releaseAndPublish releases sess (idempotent) and then publishes any pending
// flushed selection changes, clearing the slice so a trailing deferred call
// never duplicates publishes.
func (m *Manager) releaseAndPublish(sess *Session, pending *[]scroll.Change) {
	if sess != nil {
		sess.Release()
	}
	if pending == nil || len(*pending) == 0 {
		return
	}
	changes := *pending
	*pending = nil
	m.publishChanges(changes)
}
