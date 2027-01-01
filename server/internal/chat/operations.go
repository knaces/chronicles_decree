package chat

import (
	"context"
	"errors"
	"slices"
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
// position for R3); party/universe slots are computed by the runner (party
// slot math) from PrimaryPosition, and a plan named "main" is pre-reserved at
// PrimaryPosition. KeepThroughRowID is the row kept (deletion target);
// TailRowID is the newest remaining row; BoundaryID is the turn boundary row
// (may be a greeting boundary for R5/continue). PriorVariants
// carries the texts of the target turn's deleted rows by variantKey; the runner
// passes it to every settlement so replacement rows keep earlier variants.
// PriorRowIDs names, by the same key, the deleted row those texts come from, whose
// stored values go with them.
// ExtendRowID names the reply a continue extends (PrimaryPosition is then that
// row's own position); the runner passes it to the main stage's settlement.
// RewriteRowID names the party reply that gets a new version (RewritePartyReply).
// AnswersRowIDs are the rows of the turn that such a reply, or added party
// replies (AddPartyReplies), answer, oldest first.
type StageRunRequest struct {
	ChatID           string                          `json:"chat_id"`
	Operation        string                          `json:"operation"` // "send" | "regenerate" | "continue" | "party"
	KeepThroughRowID string                          `json:"keep_through_row_id"`
	BoundaryID       string                          `json:"boundary_id,omitempty"`
	BoundaryPosition int64                           `json:"boundary_position"`
	PrimaryPosition  int64                           `json:"primary_position"`
	TailRowID        string                          `json:"tail_row_id"`
	Stages           []StagePlan                     `json:"stages"`
	PriorVariants    map[string][]string             `json:"prior_variants,omitempty"`
	PriorRowIDs      map[string]string               `json:"prior_row_ids,omitempty"`
	PriorMarks       map[string]map[string]TextMarks `json:"prior_marks,omitempty"`
	ExtendRowID      string                          `json:"extend_row_id,omitempty"`
	RewriteRowID     string                          `json:"rewrite_row_id,omitempty"`
	AnswersRowIDs    []string                        `json:"answers_row_ids,omitempty"`
	// LaterRowIDs are the rows that come after the ones this run writes, or that
	// it writes anew. No prompt of the run shows them.
	LaterRowIDs []string `json:"later_row_ids,omitempty"`
}

// StageRunner executes generation stages for a chat operation. Provider calls
// occur outside any chat session lock; the runner commits rows through the
// chat manager's stage primitives (ReserveStage/SettleStage/
// DropStage). Nil makes operations that need stages fail with
// apperr.NotConfigured before mutating storage.
type StageRunner interface {
	RunStages(ctx context.Context, req StageRunRequest) error
}

// StageRunnerFunc adapts a function to StageRunner (used by tests and generation).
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
// action guard, it allocates the boundary
// position through the shared allocator (respecting stage reservations and
// registered sources), appends one user row (role user, empty origin/meta
// phase/author/member), computes PrimaryPosition = MainPositionAfter(boundary),
// and reserves the main stage at PrimaryPosition atomically in the same write
// operation. Any validation, conflict, or busy failure writes nothing and
// leaves reservations unchanged. ChangeAppended publishes after the chat
// session is released. BeginSend never invokes the StageRunner.
func (m *Manager) BeginSend(ctx context.Context, chatID, text string) (SendStart, error) {
	if strings.TrimSpace(text) == "" {
		return SendStart{}, apperr.Validation("send text is required", "text")
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return SendStart{}, err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return SendStart{}, err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return SendStart{}, err
	}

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
		_, revert, err := m.reserveStageSlot(chatID, promptscope.StageMain, primary)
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

// IsPrimaryReplyRow reports whether a committed row is a primary scene reply
// (assistant, normal origin, no member, reply/continue/empty phase); greetings
// and party/universe rows are excluded. It is the shared R3 target predicate.
func IsPrimaryReplyRow(row Row) bool {
	if row.Role != "assistant" || row.Origin != "" || row.MemberID != "" {
		return false
	}
	return row.Meta.Phase == "reply" || row.Meta.Phase == "continue" || row.Meta.Phase == ""
}

// dropPlannedStages releases the reservations of plans that never settled.
func (m *Manager) dropPlannedStages(chatID string, plans []StagePlan) {
	stages := make([]string, 0, len(plans))
	for _, plan := range plans {
		stages = append(stages, plan.Stage)
	}
	m.dropStages(chatID, stages)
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
// tails (R5) require the primary stage. Replies of the target turn that the user
// asked for by name stay where they are. Any conflict (including a shared
// allocator position conflict) returns before deleting rows. When the runner
// settles without committing any row after keepThrough (provider failure,
// cancel before text, fully suppressed output), the deleted rows are
// restored unchanged, variants included. The delete journals them in the same
// transaction, so a process exit before settlement is recovered on next open.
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
	if targetKind == "boundary" && !hasMainPlan {
		return apperr.Validation("invalid regenerate target", "party replies are written again after a main reply, and this turn has none")
	}
	if targetKind == "response" && hasMainPlan {
		return apperr.Validation("invalid operation stages", "party regeneration cannot include the primary stage")
	}
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}

	var (
		boundaryID  string
		boundaryPos int64
		keepThrough string
		tailRowID   string
		deletedIDs  []string
		deletedRows []Row
		prior       map[string][]string
		priorRowIDs map[string]string
		marks       map[string]map[string]TextMarks
		primaryPos  int64
		laterIDs    []string
		kept        Row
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
			if !IsPrimaryReplyRow(target) {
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
			turn, later := rows[idx+1:], []Row(nil)
			if end := slices.IndexFunc(turn, isBoundaryRow); end >= 0 {
				turn, later = turn[:end], turn[end:]
			}
			for _, r := range turn {
				if r.Meta.Asked {
					laterIDs = append(laterIDs, r.ID)
				}
			}
			turn = slices.DeleteFunc(slices.Clone(turn), func(r Row) bool { return r.Meta.Asked })
			deletedRows = slices.Concat(turn, later)
			kept = rows[idx]
			for _, r := range deletedRows {
				deletedIDs = append(deletedIDs, r.ID)
			}
			prior, priorRowIDs = priorVariants(turn)
			marks = priorMarks(turn)
		}
		if hasMainPlan {
			vacated := make(map[int64]bool, len(deletedRows))
			for _, r := range deletedRows {
				vacated[r.Position] = true
			}
			slots, err := m.stageSlotsTx(ctx, tx, boundaryPos, []int64{primaryPos}, vacated)
			if err != nil {
				return err
			}
			primaryPos = slots[0]
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Reserve the main stage before deleting rows so a reservation/position
	// conflict (including other position sources) fails with no row loss.
	var restoreMain func()
	if hasMainPlan {
		if _, restore, rerr := m.reserveStageSlot(chatID, promptscope.StageMain, primaryPos); rerr != nil {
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
			// source (images, other stages) is a conflict before deletion.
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
		// A new name outlives the replies it came after. It moves before the
		// journal, so it stands once whether or not they return.
		if len(deletedRows) > 0 {
			if err := m.carryRenamesTx(ctx, tx, kept, deletedRows); err != nil {
				return err
			}
			for _, row := range deletedRows {
				if len(row.Meta.Renames) > 0 {
					row.Meta.Renames = nil
					if err := m.writeRowMetaTx(ctx, tx, row); err != nil {
						return err
					}
				}
			}
		}
		for _, id := range deletedIDs {
			if err := journalReplacedRowTx(ctx, tx, keepThrough, id); err != nil {
				return err
			}
			if err := m.deleteRowRawTx(ctx, tx, id); err != nil {
				return err
			}
		}
		return m.rowsGoneTx(ctx, tx, deletedIDs)
	})
	if err != nil {
		if restoreMain != nil {
			restoreMain()
		}
		return err
	}
	if len(deletedIDs) > 0 {
		// Keep the deleted positions unallocatable until the rows settle so a
		// restore never collides with rows of another position source.
		m.holdPositions(chatID, deletedRows)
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
		PriorVariants:    prior,
		PriorRowIDs:      priorRowIDs,
		PriorMarks:       marks,
		LaterRowIDs:      laterIDs,
	}
	// Provider execution must not run under the chat session lock.
	sess.Release()
	if len(deletedIDs) > 0 {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeDeleted, OldestTouched: deletedIDs[0], RefID: deletedIDs[0]})
	}
	runErr := runner.RunStages(ctx, req)
	if runErr != nil {
		m.dropPlannedStages(chatID, plans)
	}
	if len(deletedRows) > 0 {
		// Settlement must survive a canceled run context.
		restored, err := m.settleRegenerate(context.WithoutCancel(ctx), chatID)
		if err != nil {
			m.mu.Lock()
			m.unsettled[chatID] = true
			m.mu.Unlock()
			return errors.Join(runErr, err)
		}
		if restored {
			m.dropPlannedStages(chatID, plans)
		}
	}
	return runErr
}

// settleRegenerate ends the regenerate whose replaced rows are journaled for
// chatID and publishes a restore after the session is released. On an error the
// journal and the held positions stay, so the next regenerate or process start
// settles them.
func (m *Manager) settleRegenerate(ctx context.Context, chatID string) (restored bool, err error) {
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return false, err
	}
	defer sess.Release()
	first, err := m.settleReplacedRows(ctx, sess.DB)
	if err != nil {
		return false, err
	}
	m.releaseHeldPositions(chatID)
	if first == "" {
		return false, nil
	}
	sess.Release()
	// Reordered (not appended): the rows stand before any later ones, and an
	// entry built while they were absent must notice.
	m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeReordered, OldestTouched: first, RefID: first})
	return true, nil
}

// finishSettlement settles a regenerate whose own settlement failed. Everything
// that adds rows calls it first: a row added before would decide the settlement
// against the replaced rows and discard them.
func (m *Manager) finishSettlement(ctx context.Context, chatID string) error {
	m.mu.Lock()
	pending := m.unsettled[chatID]
	m.mu.Unlock()
	if !pending {
		return nil
	}
	_, err := m.settleRegenerate(ctx, chatID)
	return err
}

// recoverReplacedRows settles a regenerate that a process exit interrupted. It
// runs when a chat handle opens, before anything reads the chat. A regenerate
// still running in this process settles its own rows.
func (m *Manager) recoverReplacedRows(ctx context.Context, chatID string, db *storage.DB) error {
	if m.hasHeldPositions(chatID) {
		return nil
	}
	_, err := m.settleReplacedRows(ctx, db)
	return err
}

// journalReplacedRowTx copies one row into replaced_row before its delete.
func journalReplacedRowTx(ctx context.Context, tx storage.Tx, keepThrough, rowID string) error {
	_, err := tx.Exec(ctx,
		`INSERT INTO replaced_row (keep_through_id, `+rowFields+`)
		 SELECT ?, `+rowFields+` FROM chat_row WHERE id = ?`, keepThrough, rowID)
	return err
}

// settleReplacedRows is the one restore-or-discard rule for journaled rows: when
// nothing committed after the kept row they return verbatim, variants included;
// otherwise the replacement stands. Asked replies stayed there through the
// regenerate, which itself never writes one, so they do not count. The journal
// clears in the same transaction. It returns the first restored row id, or ""
// when none returned. The caller holds the per-chat operation lock.
func (m *Manager) settleReplacedRows(ctx context.Context, db *storage.DB) (string, error) {
	var (
		replaced    []Row
		keepThrough string
		restore     bool
	)
	err := db.Read(ctx, func(tx storage.Tx) error {
		var err error
		replaced, err = queryRowsTx(ctx, tx, `SELECT `+rowFields+` FROM replaced_row ORDER BY position ASC, id ASC`)
		if err != nil || len(replaced) == 0 {
			return err
		}
		if err := tx.QueryRow(ctx, `SELECT keep_through_id FROM replaced_row LIMIT 1`).Scan(&keepThrough); err != nil {
			return err
		}
		tail, err := queryRowsTx(ctx, tx, rowColumns+` WHERE (position, id) >=
			(SELECT position, id FROM chat_row WHERE id = ?) ORDER BY position ASC, id ASC`, keepThrough)
		restore = len(tail) > 0 && !slices.ContainsFunc(tail[1:], func(r Row) bool { return !r.Meta.Asked })
		return err
	})
	if err != nil || len(replaced) == 0 {
		return "", err
	}
	err = db.Write(ctx, func(tx storage.Tx) error {
		if restore {
			for _, row := range replaced {
				// Another source may have taken the position; the row returns
				// right after it instead of keeping the chat from opening.
				for {
					_, occupied, err := m.alloc.Occupied(ctx, tx, row.Position)
					if err != nil {
						return err
					}
					if !occupied {
						break
					}
					row.Position++
				}
				if err := m.insertRowTx(ctx, tx, row); err != nil {
					return err
				}
			}
		} else if err := m.turnsReplacedTx(ctx, tx, replaced); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `DELETE FROM replaced_row`)
		return err
	})
	if err != nil || !restore {
		return "", err
	}
	return replaced[0].ID, nil
}

// turnsReplacedTx removes what hung on the later turns that a regenerate took
// away for good. What is still being made for one stays: the new reply stands.
func (m *Manager) turnsReplacedTx(ctx context.Context, tx storage.Tx, replaced []Row) error {
	var boundaryIDs []string
	for _, row := range replaced {
		if isBoundaryRow(row) {
			boundaryIDs = append(boundaryIDs, row.ID)
		}
	}
	if m.hooks.TurnsDeleted == nil || len(boundaryIDs) == 0 {
		return nil
	}
	if err := m.hooks.TurnsDeleted(ctx, tx, boundaryIDs); err != nil && !apperr.Is(err, apperr.CodeConflict) {
		return err
	}
	return nil
}

// Continue generates more text after a non-empty completed tail. A primary
// reply tail is extended in place: the main stage is reserved at the row's own
// position and settles as a new variant of it (ExtendRowID). Any other tail
// (party, universe, system) gets a new assistant row (meta.phase=continue,
// origin empty) at the next allocator position (excluding overlay
// reservations). Empty chats and boundary-ended chats (user-ended or
// greeting-only tails) are refused with apperr.CodeGenerateRequired. The
// StageRunner runs outside the chat session lock and commits via
// SettleStage. No rows are deleted.
func (m *Manager) Continue(ctx context.Context, chatID string) error {
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	runner := m.stageRunner()
	if runner == nil {
		return apperr.NotConfigured("stage runner is not configured")
	}
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	var (
		boundaryID  string
		boundaryPos int64
		tailRowID   string
		extendRowID string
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
		if lastRow.Meta.Hidden {
			return apperr.Validation("the last message is hidden from the prompt", "show it to the model again to continue it")
		}
		tailRowID = lastRow.ID
		if IsPrimaryReplyRow(lastRow) && strings.TrimSpace(lastRow.Text) != "" {
			extendRowID = lastRow.ID
			primaryPos = lastRow.Position
			return nil
		}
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
	if extendRowID != "" {
		// The slot is occupied by the extended row itself.
		_, _, err = m.reserveStageSlot(chatID, plan.Stage, primaryPos)
	} else {
		_, err = m.reserveStageHeld(ctx, sess, chatID, plan.Stage, primaryPos)
	}
	if err != nil {
		return err
	}
	sess.Release()
	req := StageRunRequest{
		ChatID:           chatID,
		Operation:        "continue",
		KeepThroughRowID: tailRowID,
		BoundaryID:       boundaryID,
		BoundaryPosition: boundaryPos,
		PrimaryPosition:  primaryPos,
		TailRowID:        tailRowID,
		Stages:           plans,
		ExtendRowID:      extendRowID,
	}
	if err := runner.RunStages(ctx, req); err != nil {
		m.dropPlannedStages(chatID, plans)
		return err
	}
	return nil
}

// AddPartyReplies runs party stages after everything the latest turn has. It
// deletes nothing and opens no turn: the new rows take the next free positions.
// They answer the turn from its primary reply on, or from its boundary while it
// has none. An empty chat is refused with apperr.CodeGenerateRequired.
func (m *Manager) AddPartyReplies(ctx context.Context, chatID string, stages []StagePlan, afterRowID string) error {
	plans, err := normalizeStagePlans(stages)
	if err != nil {
		return err
	}
	if slices.ContainsFunc(plans, func(p StagePlan) bool { return p.Stage == promptscope.StageMain }) {
		return apperr.Validation("invalid operation stages", "party replies cannot include the primary stage")
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	runner := m.stageRunner()
	if runner == nil {
		return apperr.NotConfigured("stage runner is not configured")
	}
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	req := StageRunRequest{ChatID: chatID, Operation: "party", Stages: plans}
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			return generateRequired("there is nothing to reply to yet")
		}
		if newest := rows[len(rows)-1].ID; afterRowID != "" && afterRowID != newest {
			return apperr.Conflict("another message was added first", map[string]any{"newest_row_id": newest})
		}
		partyChat, err := IsPartyChatTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(rows)
		turn := rows
		for i := range rows {
			if isBoundaryRow(rows[i]) {
				turn = rows[i:]
				req.BoundaryID, req.BoundaryPosition = rows[i].ID, rows[i].Position
			}
		}
		req.TailRowID = rows[len(rows)-1].ID
		if i := slices.IndexFunc(turn, IsPrimaryReplyRow); i > 0 {
			turn = turn[i:]
		}
		if partyChat {
			turn = newestTurn(rows)
		}
		for _, row := range turn {
			req.AnswersRowIDs = append(req.AnswersRowIDs, row.ID)
		}
		next, err := m.alloc.Next(ctx, tx, m.reservedPositions(chatID))
		if err != nil {
			return err
		}
		// Party slots start one gap after the primary position.
		req.PrimaryPosition = next - PositionGap
		return nil
	})
	if err != nil {
		return err
	}
	sess.Release()
	return runner.RunStages(ctx, req)
}

// RewritePartyReply writes a new version of one party member's reply on the last
// turn. The row and everything after it stay: the stage is reserved at the row's
// own position and settles as a new selected variant of it (RewriteRowID). It
// answers what comes before it in the turn, from the primary reply on, or from
// the boundary when there is none.
func (m *Manager) RewritePartyReply(ctx context.Context, chatID, rowID string, stage StagePlan) error {
	plans, err := normalizeStagePlans([]StagePlan{stage})
	if err != nil {
		return err
	}
	runner := m.stageRunner()
	if runner == nil {
		return apperr.NotConfigured("stage runner is not configured")
	}
	if err := m.finishSettlement(ctx, chatID); err != nil {
		return err
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	defer sess.Release()
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return err
	}
	req := StageRunRequest{ChatID: chatID, Operation: "regenerate", Stages: plans, RewriteRowID: rowID}
	var position int64
	err = sess.DB.Read(ctx, func(tx storage.Tx) error {
		target, err := m.getRowTx(ctx, tx, rowID)
		if err != nil {
			return err
		}
		if target.Origin != "party" || target.MemberID == "" {
			return apperr.Validation("invalid regenerate target", "row_id is not the reply of one party member")
		}
		if err := m.requireLastTurnTx(ctx, tx, target); err != nil {
			return err
		}
		position = target.Position
		rows, err := m.listAllRowsTx(ctx, tx)
		if err != nil {
			return err
		}
		deriveRows(rows)
		at := slices.IndexFunc(rows, func(r Row) bool { return r.ID == target.ID })
		for _, r := range rows[at:] {
			req.LaterRowIDs = append(req.LaterRowIDs, r.ID)
		}
		turn := rows[:at]
		for i := range turn {
			if isBoundaryRow(rows[i]) {
				turn = rows[i:at]
				req.BoundaryID, req.BoundaryPosition = rows[i].ID, rows[i].Position
			}
		}
		// A hidden row is in no prompt, so it cannot be what the reply answers.
		turn = slices.DeleteFunc(slices.Clone(turn), func(r Row) bool { return r.Meta.Hidden })
		if i := slices.IndexFunc(turn, IsPrimaryReplyRow); i > 0 {
			turn = turn[i:]
		}
		partyChat, err := IsPartyChatTx(ctx, tx)
		if err != nil {
			return err
		}
		if partyChat {
			turn = newestTurn(rows[:at])
		}
		if len(turn) == 0 {
			return generateRequired("there is nothing before this reply to answer")
		}
		for _, row := range turn {
			req.AnswersRowIDs = append(req.AnswersRowIDs, row.ID)
		}
		req.TailRowID = rows[len(rows)-1].ID
		// Party slots start one gap after the primary position.
		req.PrimaryPosition = position - PositionGap
		return nil
	})
	if err != nil {
		return err
	}
	// The slot is occupied by the row itself.
	if _, _, err := m.reserveStageSlot(chatID, plans[0].Stage, position); err != nil {
		return err
	}
	sess.Release()
	defer m.dropPlannedStages(chatID, plans)
	return runner.RunStages(ctx, req)
}
