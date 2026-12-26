package chat

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// Stage is one in-memory stage reservation: a history position held for a row
// that a running generation has not committed yet.
type Stage struct {
	ChatID   string
	Stage    string
	Position int64
}

// StageCommitInput is the final settlement input for a stage. PriorVariants is
// StageRunRequest.PriorVariants: settling a row takes the texts of the replaced
// row it stands in for. ExtendRowID is StageRunRequest.ExtendRowID: Text is then
// only the new part, and leading whitespace in it is kept as the joint.
type StageCommitInput struct {
	Text     string
	Role     string
	Author   string
	MemberID string
	Origin   string
	Meta     RowMeta

	PriorVariants map[string][]string
	PriorMarks    map[string]TextMarks
	ExtendRowID   string
	// RewriteRowID is StageRunRequest.RewriteRowID: Text is a new version of
	// that row.
	RewriteRowID string
	// CutOff marks a text that a length limit ended.
	CutOff bool
}

// LiveAction identifies the generation action currently registered on a chat
// for live-action guards (one live action per chat).
type LiveAction struct {
	ID    string `json:"action_id"`
	JobID string `json:"job_id"`
	Kind  string `json:"kind"`
}

// W5 action runner contract: one live action per chat is registered with
// BeginLiveAction before any guarded mutation, released with ReleaseLiveAction
// when the action ends, and the owning action's own writes (row edits, deletes,
// moves, selections, operations) carry WithActionOwner(ctx, actionID) so live
// guards allow them while refusing other callers. W5 never writes stage state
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

// BeginLiveAction registers the active action/job for a chat. It refuses a
// conflicting live action with 409 naming the active action/job, and is
// idempotent for the same action id.
func (m *Manager) BeginLiveAction(ctx context.Context, chatID string, action LiveAction) error {
	action.ID = strings.TrimSpace(action.ID)
	if action.ID == "" {
		return apperr.Validation("invalid live action", "action_id is required")
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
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

// ReserveStage reserves an in-memory stage slot at position before a
// provider call starts. Positions colliding with committed rows or another
// stage reservation return 409 conflict details. Re-reserving an existing stage
// name replaces its slot.
func (m *Manager) ReserveStage(ctx context.Context, chatID, stage string, position int64) (Stage, error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return Stage{}, err
	}
	defer sess.Release()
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

// reserveStageSlot installs a fresh, unbound reservation for stage at
// position in memory. Re-reserving an existing stage name
// replaces its slot. It checks closed state
// and collisions with other stages, and returns a restore closure that
// reverts the entry to its prior state (used when the surrounding
// transaction fails).
func (m *Manager) reserveStageSlot(chatID, stage string, position int64) (Stage, func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return Stage{}, nil, apperr.Busy("chat manager is closed")
	}
	stages := m.reserved[chatID]
	for otherStage, otherPosition := range stages {
		if otherStage != stage && *otherPosition == position {
			return Stage{}, nil, apperr.New(apperr.CodeConflict, "stage position already reserved", map[string]any{
				"position": position,
				"stage":    otherStage,
			})
		}
	}
	if stages == nil {
		stages = make(map[string]*int64)
		m.reserved[chatID] = stages
	}
	prev, hadPrev := stages[stage]
	slot := &position
	stages[stage] = slot
	restore := func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.reserved[chatID][stage] != slot {
			return
		}
		if hadPrev {
			m.reserved[chatID][stage] = prev
		} else {
			m.dropStagesLocked(chatID, []string{stage})
		}
	}
	return Stage{ChatID: chatID, Stage: stage, Position: position}, restore, nil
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
	snap, _, err := m.reserveStageSlot(chatID, stage, position)
	return snap, err
}

// StageState returns one in-memory stage reservation (false when absent).
func (m *Manager) StageState(chatID, stage string) (Stage, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	stage = strings.TrimSpace(stage)
	position, ok := m.reserved[chatID][stage]
	if !ok {
		return Stage{}, false
	}
	return Stage{ChatID: chatID, Stage: stage, Position: *position}, true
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
// like other stage mutations; a missing chat or data file drops stale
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
			m.dropStages(chatID, stages)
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
	m.dropStagesLocked(chatID, stages)
	return nil
}

// Stages returns every in-memory stage reservation for one chat, sorted by
// position ascending then stage name ascending (deterministic). Absent chats
// return an empty slice.
func (m *Manager) Stages(chatID string) []Stage {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Stage, 0, len(m.reserved[chatID]))
	for stage, position := range m.reserved[chatID] {
		out = append(out, Stage{ChatID: chatID, Stage: stage, Position: *position})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Position != out[j].Position {
			return out[i].Position < out[j].Position
		}
		return out[i].Stage < out[j].Stage
	})
	return out
}

func (m *Manager) dropStages(chatID string, stages []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.dropStagesLocked(chatID, stages)
}

func (m *Manager) dropStagesLocked(chatID string, stages []string) {
	for _, stage := range stages {
		delete(m.reserved[chatID], strings.TrimSpace(stage))
	}
	if len(m.reserved[chatID]) == 0 {
		delete(m.reserved, chatID)
	}
}

// SettleStage ends a stage reservation. Non-empty text commits one row at the
// reserved position, with the texts of the replaced row it stands in for as its
// earlier variants (the new text is selected), and publishes ChangeAppended.
// With ExtendRowID or RewriteRowID it instead adds a version to that row and
// publishes ChangeEdited.
// Empty text releases the reservation without a row, and is a no-op once the
// stage has settled. CommitStage is the identical completion-name alias.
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
	defer sess.Release()

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return Row{}, false, apperr.Busy("chat manager is closed")
	}
	if strings.TrimSpace(in.Text) == "" {
		m.dropStagesLocked(chatID, []string{stage})
		m.mu.Unlock()
		return Row{}, false, nil
	}
	position, ok := m.reserved[chatID][stage]
	m.mu.Unlock()
	if !ok {
		return Row{}, false, apperr.Validation("invalid stage settlement", "stage is not reserved")
	}

	if in.ExtendRowID != "" || in.RewriteRowID != "" {
		out, err := m.addVersionHeld(ctx, sess, in)
		if err != nil {
			return Row{}, false, err
		}
		m.dropStages(chatID, []string{stage})
		sess.Release()
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeEdited, OldestTouched: out.ID, RefID: out.ID})
		return out, true, nil
	}

	now := m.nowMs()
	row := Row{
		ID:        library.NewID(),
		Position:  *position,
		Role:      role,
		Author:    in.Author,
		MemberID:  in.MemberID,
		Text:      in.Text,
		Origin:    in.Origin,
		Meta:      in.Meta,
		Stage:     stage,
		CreatedAt: now,
		UpdatedAt: now,
		Revision:  1,
	}
	key := variantKey(row)
	row.Variants, row.VariantIndex = appendVariant(in.PriorVariants[key], row.Text)
	row.Marks = keepMarks(in.PriorMarks, row)
	if in.CutOff {
		markCutOff(&row)
	}
	var out Row
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		if err := m.insertRowTx(ctx, tx, row); err != nil {
			return err
		}
		var derr error
		out, derr = m.deriveRowTx(ctx, tx, row.ID)
		return derr
	})
	if err != nil {
		return Row{}, false, err
	}
	// One replaced row has one replacement.
	delete(in.PriorVariants, key)
	m.dropStages(chatID, []string{stage})
	sess.Release()
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: out.ID})
	return out, true, nil
}

// CommitStage is the completion-name alias for SettleStage.
func (m *Manager) CommitStage(ctx context.Context, chatID, stage string, in StageCommitInput) (Row, bool, error) {
	return m.SettleStage(ctx, chatID, stage, in)
}

// holdPositions keeps the positions of rows deleted by a running regenerate
// out of history allocation; releaseHeldPositions ends the hold once those rows
// are settled. One text operation runs per chat, so one hold per chat suffices.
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
	delete(m.unsettled, chatID)
	m.mu.Unlock()
}

// hasHeldPositions reports whether this process has a regenerate whose replaced
// rows are not settled.
func (m *Manager) hasHeldPositions(chatID string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.held[chatID]
	return ok
}

// dropChatState removes a chat's in-memory stage reservations, held positions,
// and live action (used on chat delete/cleanup).
func (m *Manager) dropChatState(chatID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.reserved, chatID)
	delete(m.held, chatID)
	delete(m.unsettled, chatID)
	delete(m.live, chatID)
}
