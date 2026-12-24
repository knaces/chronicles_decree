package chat

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

// StagePlan names one stage an operation requests the StageRunner to execute.
// Role/Origin/Meta default the row metadata the stage commits.
type StagePlan struct {
	Stage    string  `json:"stage"`
	Kind     string  `json:"kind,omitempty"`
	Role     string  `json:"role,omitempty"`
	Author   string  `json:"author,omitempty"`
	MemberID string  `json:"member_id,omitempty"`
	Origin   string  `json:"origin,omitempty"`
	Meta     RowMeta `json:"meta,omitempty"`
}

// StageRunRequest is the contract passed to a StageRunner after the owning
// operation's guarded deletion transaction. Stage keys/positions: primary
// slots sit at BoundaryPosition + PositionGap (or the kept primary row's
// position for R3); party/universe slots are computed by the runner (W5/party
// slot math) from PrimaryPosition, and a plan named "main" is pre-reserved at
// PrimaryPosition. KeepThroughRowID is the row kept (deletion target);
// TailRowID is the newest remaining row; BoundaryID is the turn boundary row
// (may be a greeting boundary for R5/continue). PriorCandidates carries
// memory-only candidate texts captured from stages bound to rows deleted by
// this operation, keyed by stage name; the runner seeds each reserved stage
// before generating so non-destructive selection can switch back to earlier
// alternatives.
type StageRunRequest struct {
	ChatID           string              `json:"chat_id"`
	Operation        string              `json:"operation"` // "send" | "regenerate" | "continue"
	KeepThroughRowID string              `json:"keep_through_row_id"`
	BoundaryID       string              `json:"boundary_id,omitempty"`
	BoundaryPosition int64               `json:"boundary_position"`
	PrimaryPosition  int64               `json:"primary_position"`
	TailRowID        string              `json:"tail_row_id"`
	Stages           []StagePlan         `json:"stages"`
	PriorCandidates  map[string][]string `json:"prior_candidates,omitempty"`
}

// StageRunner executes generation stages for a chat operation. Provider calls
// occur outside any chat session lock; the runner commits rows through the
// chat manager's stage primitives (ReserveStage/CommitStage/SettleStage/
// DropStage). Nil makes operations that need stages fail with
// apperr.NotConfigured before mutating storage.
type StageRunner interface {
	RunStages(ctx context.Context, req StageRunRequest) error
}

// StageRunnerFunc adapts a function to StageRunner (used by tests and W5).
type StageRunnerFunc func(ctx context.Context, req StageRunRequest) error

// RunStages implements StageRunner.
func (f StageRunnerFunc) RunStages(ctx context.Context, req StageRunRequest) error {
	return f(ctx, req)
}

// SendStart is the result of BeginSend: the committed user boundary row and
// the StageRunRequest the pipeline hands to the StageRunner after dispatch.
type SendStart struct {
	Boundary Row
	Request  StageRunRequest
}

// BeginSend is the send owner operation. Under one chat session with the live
// action guard and a pending-selection flush, it allocates the boundary
// position through the shared allocator (respecting overlay reservations and
// registered sources), appends one user row (role user, empty origin/meta
// phase/author/member), computes PrimaryPosition = MainPositionAfter(boundary),
// and reserves the main stage at PrimaryPosition atomically in the same write
// operation. Any validation, conflict, or busy failure writes nothing and
// leaves overlay state unchanged. ChangeAppended publishes after the chat
// session is released. BeginSend never invokes the StageRunner.
func (m *Manager) BeginSend(ctx context.Context, chatID, text string) (SendStart, error) {
	if strings.TrimSpace(text) == "" {
		return SendStart{}, apperr.Validation("send text is required", "text")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return SendStart{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return SendStart{}, err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return SendStart{}, ferr
	}
	pending = flushed

	now := m.nowMs()
	var (
		boundary   Row
		primaryPos int64
		restore    func()
	)
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		pos, err := m.alloc.Next(ctx, tx, m.reservedPositions(chatID))
		if err != nil {
			return err
		}
		primary := MainPositionAfter(pos)
		if err := validateStageSlot(promptscope.StageMain, primary); err != nil {
			return err
		}
		if err := m.ensureStagePositionFreeTx(ctx, tx, primary); err != nil {
			return err
		}
		row := Row{
			ID:        library.NewID(),
			Position:  pos,
			Role:      "user",
			Text:      text,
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
		_, revert, err := m.reserveStageOverlay(chatID, promptscope.StageMain, primary)
		if err != nil {
			return err
		}
		restore = revert
		boundary = derived
		primaryPos = primary
		return nil
	})
	if err != nil {
		if restore != nil {
			restore()
		}
		return SendStart{}, err
	}
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeAppended, RefID: boundary.ID})
	req := StageRunRequest{
		ChatID:           chatID,
		Operation:        "send",
		BoundaryID:       boundary.ID,
		BoundaryPosition: boundary.Position,
		PrimaryPosition:  primaryPos,
		Stages:           []StagePlan{defaultMainPlan("primary", "reply")},
	}
	return SendStart{Boundary: boundary, Request: req}, nil
}

func generateRequired(msg string) error {
	return apperr.New(apperr.CodeGenerateRequired, msg, nil)
}

func defaultMainPlan(kind, phase string) StagePlan {
	return StagePlan{
		Stage:  promptscope.StageMain,
		Kind:   kind,
		Role:   "assistant",
		Origin: "",
		Meta:   RowMeta{Phase: phase},
	}
}

func normalizeStagePlans(plans []StagePlan) ([]StagePlan, error) {
	if len(plans) == 0 {
		return nil, apperr.Validation("invalid operation stages", "at least one stage is required")
	}
	out := make([]StagePlan, len(plans))
	seen := make(map[string]bool, len(plans))
	for i, p := range plans {
		p.Stage = strings.TrimSpace(p.Stage)
		if p.Stage == "" {
			return nil, apperr.Validation("invalid operation stages", "stage name is required")
		}
		if seen[p.Stage] {
			return nil, apperr.Validation("invalid operation stages", "duplicate stage "+p.Stage)
		}
		seen[p.Stage] = true
		p.Kind = strings.TrimSpace(p.Kind)
		if p.Role == "" {
			p.Role = "assistant"
		}
		if err := validateRowFields(p.Role, p.Origin, p.Meta); err != nil {
			return nil, err
		}
		out[i] = p
	}
	return out, nil
}

// isPrimaryReplyRow reports whether a committed row is a primary scene reply
// (assistant, normal origin, no member, reply/continue/empty phase); greetings
// and party/universe rows are excluded. It is the shared R3 target predicate.
func isPrimaryReplyRow(row Row) bool {
	if row.Role != "assistant" || row.Origin != "" || row.MemberID != "" {
		return false
	}
	return row.Meta.Phase == "reply" || row.Meta.Phase == "continue" || row.Meta.Phase == ""
}

// dropUncommittedStage removes one planned stage when it never bound to a
// committed row, regardless of candidates. Stages bound to committed rows are
// kept (committed rows are never deleted by runner cleanup).
func (m *Manager) dropUncommittedStage(chatID, stage string) {
	m.dropUncommittedStages(chatID, []string{stage})
}

// dropUncommittedStages removes every named stage still unbound (rowID empty).
// Candidate-bearing uncommitted stages are dropped too; stages bound to
// committed rows are kept.
func (m *Manager) dropUncommittedStages(chatID string, stages []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	ov := m.overlays[chatID]
	if ov == nil {
		return
	}
	for _, stage := range stages {
		stage = strings.TrimSpace(stage)
		st := ov.stages[stage]
		if st == nil || st.rowID != "" {
			continue
		}
		delete(ov.stages, stage)
	}
	if !ov.hasDirty() && ov.timer != nil {
		ov.timer.Stop()
		ov.timer = nil
	}
	if len(ov.stages) == 0 && ov.timer == nil {
		delete(m.overlays, chatID)
	}
}

func (m *Manager) dropPlannedUncommittedStages(chatID string, plans []StagePlan) {
	stages := make([]string, 0, len(plans))
	for _, plan := range plans {
		stages = append(stages, plan.Stage)
	}
	m.dropUncommittedStages(chatID, stages)
}

// SelectCandidate is the R1 entry point (alias of SelectStageCandidate):
// non-destructive candidate selection with debounced flush.
func (m *Manager) SelectCandidate(ctx context.Context, chatID, stage string, index int) (Stage, error) {
	return m.SelectStageCandidate(ctx, chatID, stage, index)
}

// RemoveCandidate is the R6 candidate-removal entry point (alias of
// RemoveStageCandidate); deleting a response row is DeleteResponse.
func (m *Manager) RemoveCandidate(ctx context.Context, chatID, stage string, index int) (Stage, error) {
	return m.RemoveStageCandidate(ctx, chatID, stage, index)
}

// RegeneratePrimary is R2: regenerate the primary response from a user
// boundary, deleting every row after the boundary and running the primary
// stage at boundary.Position + PositionGap. Greeting boundaries are rejected.
func (m *Manager) RegeneratePrimary(ctx context.Context, chatID, boundaryRowID string) error {
	return m.runRegenerate(ctx, chatID, "boundary", boundaryRowID, []StagePlan{defaultMainPlan("primary", "reply")})
}

// RegenerateParty is R3: regenerate the party block after a kept primary
// response row, deleting every row after that response and running the
// supplied party stages. Boundary/greeting rows and non-primary response rows
// (party/universe rows) are rejected; the primary stage is never part of R3.
func (m *Manager) RegenerateParty(ctx context.Context, chatID, primaryRowID string, stages []StagePlan) error {
	if len(stages) == 0 {
		return apperr.Validation("invalid operation stages", "at least one party stage is required")
	}
	return m.runRegenerate(ctx, chatID, "response", primaryRowID, stages)
}

// RegenerateTurn is R4: regenerate the whole turn from a user boundary,
// deleting every row after the boundary and running the supplied stages
// (defaults to the primary stage when omitted). Greeting boundaries are
// rejected.
func (m *Manager) RegenerateTurn(ctx context.Context, chatID, boundaryRowID string, stages []StagePlan) error {
	if len(stages) == 0 {
		stages = []StagePlan{defaultMainPlan("primary", "reply")}
	}
	return m.runRegenerate(ctx, chatID, "boundary", boundaryRowID, stages)
}

// GenerateResponses is R5: generate responses for an empty tail (the newest
// row must be a turn boundary) without deleting any rows.
func (m *Manager) GenerateResponses(ctx context.Context, chatID string, stages []StagePlan) error {
	if len(stages) == 0 {
		stages = []StagePlan{defaultMainPlan("primary", "reply")}
	}
	return m.runRegenerate(ctx, chatID, "empty_tail", "", stages)
}

// runRegenerate is the single guarded regenerate primitive: it validates the
// target and stage plans, resolves the target and any main reservation inside
// the chat session, verifies the reservation position is free of non-deleted
// rows and other position sources, reserves an in-memory main stage when
// planned, deletes rows after keepThrough (except empty_tail R5) in one writer
// transaction, publishes ChangeDeleted for removed rows, then invokes the
// StageRunner outside the chat session lock. Greeting rows are never
// regenerate targets; response targets (R3) must be primary replies; empty
// tails (R5) require the primary stage. Any conflict (including a shared
// allocator position conflict) returns before deleting rows. When the runner
// settles without committing any row after keepThrough (provider failure,
// cancel before text, fully suppressed output), the deleted rows and their
// candidate stages are restored unchanged.
func (m *Manager) runRegenerate(ctx context.Context, chatID, targetKind, keepThroughRowID string, stages []StagePlan) error {
	plans, err := normalizeStagePlans(stages)
	if err != nil {
		return err
	}
	runner := m.stageRunner()
	if runner == nil {
		return apperr.NotConfigured("stage runner is not configured")
	}
	if targetKind != "empty_tail" && strings.TrimSpace(keepThroughRowID) == "" {
		return apperr.Validation("invalid operation target", "target row id is required")
	}
	hasMainPlan := false
	for i := range plans {
		if plans[i].Stage == promptscope.StageMain {
			hasMainPlan = true
			break
		}
	}
	if targetKind == "empty_tail" && !hasMainPlan {
		return apperr.Validation("invalid regenerate target", "empty tail requires the primary stage")
	}
	if targetKind == "response" && hasMainPlan {
		return apperr.Validation("invalid operation stages", "party regeneration cannot include the primary stage")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed

	var (
		boundaryID  string
		boundaryPos int64
		keepThrough string
		tailRowID   string
		deletedIDs  []string
		deletedRows []Row
		primaryPos  int64
	)
	// Resolve and validate the target under the chat session. The session
	// serializes all chat writes, so this read-only pass and the delete write
	// below see the same row snapshot.
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(rows)
		idx := -1
		switch targetKind {
		case "boundary":
			for i := range rows {
				if rows[i].ID == keepThroughRowID {
					idx = i
					break
				}
			}
			if idx < 0 {
				return apperr.NotFound("chat row not found")
			}
			target := rows[idx]
			if target.Origin == "greeting" {
				return apperr.Validation("invalid regenerate target", "greeting rows cannot be regenerated")
			}
			if !isBoundaryRow(target) {
				return apperr.Validation("invalid regenerate target", "target row is not a turn boundary")
			}
			boundaryID = target.ID
			boundaryPos = target.Position
			keepThrough = target.ID
			tailRowID = target.ID
			primaryPos = MainPositionAfter(boundaryPos)
		case "response":
			for i := range rows {
				if rows[i].ID == keepThroughRowID {
					idx = i
					break
				}
			}
			if idx < 0 {
				return apperr.NotFound("chat row not found")
			}
			target := rows[idx]
			if target.Origin == "greeting" || isBoundaryRow(target) {
				return apperr.Validation("invalid regenerate target", "target row is not a response row")
			}
			if !isPrimaryReplyRow(target) {
				return apperr.Validation("invalid regenerate target", "target row is not a primary reply row")
			}
			boundaryID = target.Parent
			if boundaryID != "" {
				for i := range rows {
					if rows[i].ID == boundaryID {
						boundaryPos = rows[i].Position
						break
					}
				}
			}
			keepThrough = target.ID
			tailRowID = target.ID
			// Party slots anchor to the kept primary row's actual position
			// (its position may differ from boundary+1000 after moves).
			primaryPos = target.Position
		case "empty_tail":
			lastBoundary := -1
			for i := range rows {
				if isBoundaryRow(rows[i]) {
					lastBoundary = i
				}
			}
			if lastBoundary < 0 {
				return apperr.Validation("invalid regenerate target", "no turn boundary exists")
			}
			if lastBoundary != len(rows)-1 {
				return apperr.Validation("invalid regenerate target", "tail is not empty")
			}
			boundaryID = rows[lastBoundary].ID
			boundaryPos = rows[lastBoundary].Position
			keepThrough = boundaryID
			tailRowID = boundaryID
			primaryPos = MainPositionAfter(boundaryPos)
		default:
			return apperr.Validation("invalid regenerate target", "unknown target kind")
		}
		if targetKind != "empty_tail" {
			for _, r := range rows[idx+1:] {
				deletedIDs = append(deletedIDs, r.ID)
				deletedRows = append(deletedRows, r)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Capture the stages bound to rows about to be deleted (before the main
	// reservation replaces its slot): their memory-only candidates seed the new
	// stage slots, and a run that commits nothing rebinds them.
	deletedStages := m.stagesForRows(chatID, deletedIDs)
	priorCandidates := map[string][]string{}
	for _, st := range deletedStages {
		if len(st.candidates) > 0 {
			priorCandidates[st.stage] = append([]string(nil), st.candidates...)
		}
	}
	// Reserve the main stage before deleting rows so a reservation/position
	// conflict (including other position sources) fails with no row loss.
	var restoreMain func()
	if hasMainPlan {
		if _, restore, rerr := m.reserveStageOverlay(chatID, promptscope.StageMain, primaryPos); rerr != nil {
			return rerr
		} else {
			restoreMain = restore
		}
	}
	deletedSet := make(map[string]bool, len(deletedIDs))
	for _, id := range deletedIDs {
		deletedSet[id] = true
	}
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		if hasMainPlan {
			// A chat row occupying the slot is allowed only when that row is
			// deleted by this operation; any other row or registered position
			// source (images, other overlays) is a conflict before deletion.
			var occupantID string
			rowErr := tx.QueryRow(ctx, `SELECT id FROM chat_row WHERE position = ? ORDER BY id ASC LIMIT 1`, primaryPos).Scan(&occupantID)
			if rowErr == nil {
				if !deletedSet[occupantID] {
					return stagePositionConflict(primaryPos, chatRowSourceName, occupantID)
				}
			} else if !errors.Is(rowErr, storage.ErrNoRows) {
				return rowErr
			}
			source, occupied, oerr := m.alloc.OccupiedExcept(ctx, tx, primaryPos, chatRowSourceName)
			if oerr != nil {
				return oerr
			}
			if occupied {
				return stagePositionConflict(primaryPos, source, "")
			}
		}
		for _, id := range deletedIDs {
			if err := m.deleteRowRawTx(ctx, tx, id); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		if restoreMain != nil {
			restoreMain()
		}
		return err
	}
	if len(deletedIDs) > 0 {
		m.dropStagesForRows(chatID, deletedIDs)
		// Keep the deleted positions unallocatable until the run settles so a
		// restore never collides with rows of another position source.
		m.holdPositions(chatID, deletedRows)
		defer m.releaseHeldPositions(chatID)
	}
	req := StageRunRequest{
		ChatID:           chatID,
		Operation:        "regenerate",
		KeepThroughRowID: keepThrough,
		BoundaryID:       boundaryID,
		BoundaryPosition: boundaryPos,
		PrimaryPosition:  primaryPos,
		TailRowID:        tailRowID,
		Stages:           plans,
		PriorCandidates:  priorCandidates,
	}
	// Provider execution must not run under the chat session lock.
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	if len(deletedIDs) > 0 {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedIDs[0], RefID: deletedIDs[0]})
	}
	runErr := runner.RunStages(ctx, req)
	if runErr != nil {
		m.dropPlannedUncommittedStages(chatID, plans)
	}
	if len(deletedRows) > 0 {
		// Settlement must survive a canceled run context.
		if err := m.restoreReplacedRows(context.WithoutCancel(ctx), chatID, keepThrough, deletedRows, deletedStages, plans); err != nil {
			return errors.Join(runErr, err)
		}
	}
	return runErr
}

// restoreReplacedRows re-inserts the rows a regenerate deleted, verbatim, when
// the run committed nothing after keepThrough, and rebinds their candidate
// stages. It is a no-op when any replacement row committed.
func (m *Manager) restoreReplacedRows(ctx context.Context, chatID, keepThrough string, rows []Row, stages []stageState, plans []StagePlan) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	restored := false
	err = sess.DB.Write(ctx, func(tx storage.Tx) error {
		current, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(current) == 0 || current[len(current)-1].ID != keepThrough {
			return nil
		}
		for _, row := range rows {
			if err := m.insertRowTx(ctx, tx, row); err != nil {
				return err
			}
		}
		restored = true
		return nil
	})
	if err != nil || !restored {
		return err
	}
	m.dropPlannedUncommittedStages(chatID, plans)
	m.restoreStages(chatID, stages)
	sess.Release()
	// Reordered (not appended): entries rebuilt while the rows were absent must
	// rebuild again.
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeReordered, OldestTouched: rows[0].ID, RefID: rows[0].ID})
	return nil
}

// Continue appends a new assistant row after a non-empty completed tail
// (meta.phase=continue, origin empty). Empty chats, boundary-ended chats
// (user-ended or greeting-only tails) are refused with apperr.CodeGenerateRequired.
// It reserves the main stage at the next allocator position (excluding overlay
// reservations) and invokes the StageRunner outside the chat session lock; the
// runner commits via CommitStage/SettleStage. No rows are deleted.
func (m *Manager) Continue(ctx context.Context, chatID string) error {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	runner := m.stageRunner()
	if runner == nil {
		return apperr.NotConfigured("stage runner is not configured")
	}
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return ferr
	}
	pending = flushed
	var (
		boundaryID  string
		boundaryPos int64
		tailRowID   string
		primaryPos  int64
	)
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return generateRequired("nothing to continue")
		}
		lastBoundary := -1
		for i := range rows {
			if isBoundaryRow(rows[i]) {
				lastBoundary = i
			}
		}
		if lastBoundary == len(rows)-1 {
			return generateRequired("tail is empty or user-ended")
		}
		if lastBoundary >= 0 {
			boundaryID = rows[lastBoundary].ID
			boundaryPos = rows[lastBoundary].Position
		}
		lastRow := rows[len(rows)-1]
		if lastRow.Role == "user" {
			return generateRequired("tail is user-ended")
		}
		tailRowID = lastRow.ID
		pos, err := m.alloc.Next(ctx, tx, m.reservedPositions(chatID))
		if err != nil {
			return err
		}
		primaryPos = pos
		return nil
	})
	if err != nil {
		return err
	}
	plan := defaultMainPlan("continue", "continue")
	plans := []StagePlan{plan}
	if _, err := m.reserveStageHeld(ctx, sess, chatID, plan.Stage, primaryPos); err != nil {
		return err
	}
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	req := StageRunRequest{
		ChatID:           chatID,
		Operation:        "continue",
		KeepThroughRowID: tailRowID,
		BoundaryID:       boundaryID,
		BoundaryPosition: boundaryPos,
		PrimaryPosition:  primaryPos,
		TailRowID:        tailRowID,
		Stages:           plans,
	}
	if err := runner.RunStages(ctx, req); err != nil {
		m.dropPlannedUncommittedStages(chatID, plans)
		return err
	}
	return nil
}
