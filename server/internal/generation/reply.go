package generation

// reply.go owns the reply pipeline entry point (runReplyJob), the chat
// StageRunner (RunStages), and the send/continue/regenerate/party dispatch.
// Stage settlement, commands, response-id recording, and cancel/failure
// outcomes all flow through the single executeMainStage path.

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
)

type runStateKey struct{}
type partyPlanKey struct{}

// partyPlan carries the precomputed selection and stage plans for R3/R5 party
// actions through the chat operation into RunStages.
type partyPlan struct {
	selection party.Selection
	plans     []chat.StagePlan
}

func withPartyPlan(ctx context.Context, plan *partyPlan) context.Context {
	return context.WithValue(ctx, partyPlanKey{}, plan)
}

func partyPlanFromCtx(ctx context.Context) *partyPlan {
	if ctx == nil {
		return nil
	}
	if plan, ok := ctx.Value(partyPlanKey{}).(*partyPlan); ok {
		return plan
	}
	return nil
}

// runState is the shared per-job reply pipeline state read by RunStages after
// the chat operation returns.
type runState struct {
	settings       chat.Settings
	mainStarted    bool
	mainCommitted  bool
	mainRow        chat.Row
	mainRowID      string
	mainErr        error
	canceled       bool
	deferredNotice bool
	// silent holds the ids of asked members that answered without writing anything.
	silent []string
	// mayPass has an asked member of a party chat hear that silence is allowed.
	mayPass bool
	// lastStageRowID is the newest row a party or universe stage committed.
	lastStageRowID string
	// direction is a regenerate's one-off guidance for the main reply.
	direction string
	// replacedAfter is the kept row id once a regenerate deleted its tail.
	replacedAfter string
	// keptLater are the rows of that turn the regenerate did not delete.
	keptLater []string
}

func withReplyState(ctx context.Context, st *runState) context.Context {
	return context.WithValue(ctx, runStateKey{}, st)
}

func replyStateFrom(ctx context.Context) *runState {
	if ctx == nil {
		return nil
	}
	if st, ok := ctx.Value(runStateKey{}).(*runState); ok {
		return st
	}
	return nil
}

type replyRun struct {
	m      *Manager
	j      *job
	ctx    context.Context
	chatID string
	st     *runState
	// priorVariants are the replaced rows' texts, consumed by settlement.
	priorVariants map[string][]string
	priorRowIDs   map[string]string
	priorMarks    map[string]map[string]chat.TextMarks
	primaryRowID  string // the reply that later stages react to
	// extendRowID is the reply a continue extends, consumed by settlement.
	extendRowID string
	// rewriteRowID is the party reply that gets a new version, consumed by
	// settlement.
	rewriteRowID string
	// earlierRowIDs are the rows of the turn after the primary that were there
	// before this run and that it answers too.
	earlierRowIDs []string
	// laterRowIDs are kept rows that no prompt of this run shows.
	laterRowIDs []string
	// partyRowIDs are the party rows committed by this run, in slot order.
	partyRowIDs []string
}

// runReplyJob is the reply pipeline entry point invoked for chat text actions
// (send/regenerate/continue/party) when Options.TextRun is nil. The core
// executeJob/finishJob pair owns the terminal job event, durable action
// terminal state, live-action release guard, and scheduler wake.
func (m *Manager) runReplyJob(j *job, rec actionRecord) jobResult {
	if m.chat == nil || m.scroll == nil || m.promptSource == nil || m.providers == nil {
		return jobResult{Err: apperr.NotConfigured("reply pipeline is not configured")}
	}
	ctx := j.context()
	chatID := j.chatID()
	if chatID == "" {
		chatID = rec.Owner.ID
	}
	if strings.TrimSpace(chatID) == "" {
		return jobResult{Err: apperr.NotConfigured("reply pipeline is not configured")}
	}
	// The scheduler registers the chat live action synchronously before the
	// job starts, so no REST mutation can interleave between job start and
	// pipeline state reads. finishJob releases it after the durable terminal
	// write and terminal event.
	ownerCtx := chat.WithActionOwner(ctx, rec.ID)
	settings, err := m.chat.GetSettings(ownerCtx, chatID)
	if err != nil {
		return jobResult{Err: err}
	}
	st := &runState{settings: settings}
	actxCtx := withJob(withReplyState(ownerCtx, st), j)
	r := &replyRun{m: m, j: j, ctx: actxCtx, chatID: chatID, st: st}
	res := r.dispatch(rec)
	replyRowID := ""
	if chat.IsPartyChat(settings.Values) {
		replyRowID = st.lastStageRowID
	} else if st.mainCommitted && st.mainErr == nil {
		replyRowID = st.mainRowID
	}
	if m.opts.AfterReply != nil && res.Err == nil && !res.Canceled && replyRowID != "" {
		if err := m.opts.AfterReply(r.settleCtx(), j.handle, replyRowID); err != nil {
			r.recordAttempt("", err)
		}
	}
	return res
}

func (r *replyRun) dispatch(rec actionRecord) jobResult {
	switch rec.Type {
	case "send":
		return r.runSend(rec)
	case "continue":
		return r.runContinue(rec)
	case "regenerate":
		return r.runRegenerate(rec)
	case "party":
		return r.runParty(rec)
	default:
		return jobResult{Err: apperr.NotConfigured("unsupported reply action type " + rec.Type)}
	}
}

func (r *replyRun) finalizeResult(opErr error) jobResult {
	st := r.st
	outcome := map[string]any{}
	if st.mainRowID != "" {
		outcome["row_id"] = st.mainRowID
		outcome["turn_id"] = st.mainRowID
	}
	if st.deferredNotice {
		outcome["deferred_notice"] = true
	}
	if len(st.silent) > 0 {
		outcome["silent"] = st.silent
	}
	jctxErr := r.j.context().Err()
	canceled := st.canceled || errors.Is(opErr, context.Canceled) || jctxErr != nil
	if canceled {
		return jobResult{Canceled: true, Outcome: outcome}
	}
	if opErr != nil {
		// A main-stage failure that still committed partial visible text is
		// not a terminal job error: the attempt error is recorded on the job.
		if st.mainErr != nil && st.mainCommitted {
			return jobResult{Outcome: outcome}
		}
		return jobResult{Err: opErr, Outcome: outcome}
	}
	return jobResult{Outcome: outcome}
}

func (m *Manager) resolveConnection(ctx context.Context, q ConnectionQuery) (ResolvedConnection, error) {
	if m.opts.ConnectionResolver == nil {
		return ResolvedConnection{}, apperr.NotConfigured("connection resolver is not configured")
	}
	return m.opts.ConnectionResolver(ctx, q)
}

func allowDBFor(settings chat.Settings, operation string) bool {
	if operation == "party" {
		return false
	}
	v, ok := settings.Values[chat.SettingActionsDB].(bool)
	if !ok {
		return true
	}
	return v
}

func (r *replyRun) settleCtx() context.Context {
	return context.WithoutCancel(r.ctx)
}

// discardPlaceholder settles an empty stage result: unbound reservations are
// removed; a stage bound to a committed row is left untouched. A failed
// settlement records an attempt error and never fails the reply.
func (r *replyRun) discardPlaceholder(stage string) {
	if _, _, err := r.m.chat.SettleStage(r.settleCtx(), r.chatID, stage, chat.StageCommitInput{Role: "assistant"}); err != nil {
		r.recordAttempt(stage, err)
	}
}

func (r *replyRun) recordAttempt(stage string, err error) {
	code, msg := errorCodeMessage(err)
	r.j.addAttemptError(stage, code, msg)
}

func (r *replyRun) recordResponse(win scroll.Window, snap scroll.Snapshot, conn scroll.ConnectionSnapshot, responseID string) {
	responseID = strings.TrimSpace(responseID)
	if responseID == "" {
		return
	}
	key, err := scroll.ResolveEntryKey(win, snap, conn)
	if err != nil {
		return
	}
	r.m.scroll.RecordResponse(key, responseID)
}

func allowBlockFilter(allowDB bool) func(string) bool {
	if allowDB {
		return nil
	}
	return func(tag string) bool { return tag != "db" }
}

func (r *replyRun) finalTransform(text string, engine *regex.Engine, target string, expand func(string) string, allowDB bool) commands.ResponseOutput {
	return commands.TransformResponse(commands.ResponseTransform{
		Regex:   engine,
		Actions: r.m.actionTags,
	}, commands.ResponseInput{
		Text:                text,
		Target:              target,
		Final:               true,
		ExpandCommandMacros: expand,
		AllowBlockCommands:  allowBlockFilter(allowDB),
	})
}

// cutInterrupted drops the end of a reply without its own ending that the stream was
// still hiding, so it is not committed.
func (r *replyRun) cutInterrupted(engine *regex.Engine, raw, target string) string {
	if r.m.actionTags != nil {
		raw = r.m.actionTags.WithholdPartial(raw)
	}
	return engine.CutUnclosed(raw, target)
}

// mainReplyContext identifies the primary reply; rowID is empty when the output
// was suppressed and nothing committed.
func mainReplyContext(rowID string) commands.ReplyContext {
	return commands.ReplyContext{RowID: rowID, OwnerKind: "universe", TargetKind: "user"}
}

// postCommit executes collected generated commands and dispatches action-tag
// handlers once after commit. Failures are recorded as attempt errors and
// never fail the reply. On cancel/failure settlement the action owner context
// is detached from cancellation so post-commit settlement still runs once.
func (r *replyRun) postCommit(stage, bodyText string, out commands.ResponseOutput, memberID string, main, unfinished bool, reply commands.ReplyContext) {
	execCtx := r.ctx
	if execCtx.Err() != nil {
		execCtx = context.WithoutCancel(r.ctx)
	}
	meta := commands.RequestMeta{ChatID: r.chatID, Context: commands.ContextGenerated, Reply: reply,
		Unfinished: unfinished || execCtx != r.ctx}
	if r.m.commands != nil {
		for _, command := range out.Commands {
			cmdText := strings.TrimSpace(command.Text)
			if cmdText == "" {
				continue
			}
			meta.Character, meta.OwnRule = command.Character, command.OwnRule
			if _, err := r.m.commands.Execute(execCtx, cmdText, meta); err != nil {
				r.recordAttempt(stage, err)
			}
		}
	}
	if r.m.actionTags != nil {
		res := r.m.actionTags.Process(execCtx, bodyText, commands.ActionRequest{
			ChatID: r.chatID,
			Member: memberID,
			Main:   main,
			Reply:  reply,
		})
		for _, err := range res.Errors {
			r.recordAttempt(stage, err)
		}
	}
	if follow := r.m.opts.FollowExpression; follow != nil && reply.RowID != "" {
		if err := follow(execCtx, r.chatID, reply.RowID); err != nil {
			r.recordAttempt(stage, err)
		}
	}
	if reply.RowID != "" {
		// The commit event went out before the expression, choices and pictures were known.
		if row, err := r.m.chat.GetRow(execCtx, r.chatID, reply.RowID); err == nil && (row.Meta.Expression != "" || len(row.Meta.Choices) > 0 || len(row.Meta.Pictures) > 0 || row.Meta.Background != nil || row.Meta.Music != nil) {
			r.j.emitCommit("", []EventRow{RowToEventRow(row)})
		}
	}
}

// --- send ---

func (r *replyRun) runSend(rec actionRecord) jobResult {
	var p sendPayload
	if err := decodePayloadMap(r.j.payloadMap(), &p); err != nil {
		return jobResult{Err: err}
	}
	text := p.Text
	if chat.IsPartyChat(r.st.settings.Values) {
		return r.runPostMessage(text)
	}
	resolved, err := r.m.resolveConnection(r.ctx, ConnectionQuery{ChatID: r.chatID, CallKind: CallScene})
	if err != nil {
		return jobResult{Err: err}
	}
	if r.ctx.Err() != nil {
		return jobResult{Canceled: true}
	}
	snap, err := r.m.promptSource.Snapshot(r.ctx, r.chatID)
	if err != nil {
		return jobResult{Err: err}
	}
	engine := compileRules(snap)
	profile := resolved.Profile.Normalized()
	win := scroll.Window{
		ChatID:   r.chatID,
		ConnID:   resolved.ConnectionID,
		Surface:  scroll.SurfaceForProfile(profile),
		Grouping: resolved.Grouping,
		Profile:  profile,
		ScopeID:  promptscope.ScopeMain,
		Main:     scroll.Main{Kind: scroll.MainText, Text: text},
	}
	payload, err := r.m.scroll.Pull(r.ctx, snapshotSource{snap: snap}, scroll.PullRequest{Window: win, Connection: resolved.Scroll})
	if err != nil {
		return jobResult{Err: err}
	}
	expand := commandMacroExpander(snap, "")
	rules := buildRenderRules(snap, engine, "", regex.TargetUserMessage)
	plan := chat.StagePlan{
		Stage:  promptscope.StageMain,
		Kind:   "primary",
		Role:   "assistant",
		Origin: "",
		Meta:   chat.RowMeta{Phase: "reply", JobID: r.j.jobID()},
	}
	var start chat.SendStart
	onOpen := func() error {
		var berr error
		start, berr = r.m.chat.BeginSend(r.ctx, r.chatID, text)
		if berr != nil {
			return berr
		}
		r.j.setTurnID(start.Boundary.ID)
		r.emitSendStart(start)
		r.j.emitCommit("", []EventRow{RowToEventRow(start.Boundary)})
		r.j.emitStageStart(promptscope.StageMain)
		r.st.mainStarted = true
		return nil
	}
	err = r.executeMainStage(mainStageOpts{
		plan:                plan,
		operation:           "send",
		win:                 win,
		resolved:            resolved,
		snap:                snap,
		payload:             payload,
		engine:              engine,
		rules:               rules,
		responseTarget:      regex.TargetToUserResponse,
		allowDB:             allowDBFor(r.st.settings, "send"),
		expand:              expand,
		onOpen:              onOpen,
		dropReservedOnAbort: false,
	})
	if err != nil {
		return r.finalizeResult(err)
	}
	if !r.st.canceled && r.st.mainCommitted && r.st.mainRowID != "" {
		if perr := r.runPhaseStages(start.Request, r.st.mainRowID, start.Request.PrimaryPosition, true); perr != nil {
			return r.finalizeResult(perr)
		}
	}
	return r.finalizeResult(nil)
}

// runPostMessage writes the user's message in a party chat. No model is asked;
// the windows that show the chat ask the members for replies.
func (r *replyRun) runPostMessage(text string) jobResult {
	row, err := r.m.chat.PostMessage(r.ctx, r.chatID, text)
	if err != nil {
		return jobResult{Err: err}
	}
	r.j.setTurnID(row.ID)
	r.j.setWork(WorkMessage)
	r.emitStart(chat.StageRunRequest{ChatID: r.chatID, Operation: "send", BoundaryID: row.ID, BoundaryPosition: row.Position}, nil, nil)
	r.j.emitCommit("", []EventRow{RowToEventRow(row)})
	return jobResult{Outcome: map[string]any{"row_id": row.ID, "turn_id": row.ID}}
}

// --- continue ---

func (r *replyRun) runContinue(_ actionRecord) jobResult {
	opErr := r.m.chat.Continue(r.ctx, r.chatID)
	return r.finalizeResult(opErr)
}

// --- regenerate ---

func rowIndexByID(rows []chat.Row, id string) int {
	for i := range rows {
		if rows[i].ID == id {
			return i
		}
	}
	return -1
}

func (r *replyRun) runRegenerate(_ actionRecord) jobResult {
	var p regeneratePayload
	if err := decodePayloadMap(r.j.payloadMap(), &p); err != nil {
		return jobResult{Err: err}
	}
	stages := make([]chat.StagePlan, 0, len(p.Stages))
	for _, sp := range p.Stages {
		stages = append(stages, stagePlanFromPayload(sp))
	}
	hasMain := false
	for _, s := range stages {
		if s.Stage == promptscope.StageMain {
			hasMain = true
			break
		}
	}
	if rowID := strings.TrimSpace(p.RowID); rowID != "" {
		return r.runRewrite(rowID)
	}
	r.st.direction = strings.TrimSpace(p.Direction)
	keepThrough := strings.TrimSpace(p.KeepThrough)
	rows, err := r.m.chat.AllRows(r.ctx, r.chatID)
	if err != nil {
		return jobResult{Err: err}
	}
	var opErr error

	if keepThrough == "" {
		if len(rows) == 0 {
			return jobResult{Err: apperr.Validation("invalid regenerate target", "no turn boundary exists")}
		}
		newest := rows[len(rows)-1]
		if chat.IsBoundary(newest) {
			// R5: empty tail after the newest boundary.
			opErr = r.m.chat.GenerateResponses(r.ctx, r.chatID, stages)
		} else if len(stages) > 0 && !hasMain {
			// R3: party-only stages target the newest primary reply.
			idx := -1
			for i := len(rows) - 1; i >= 0; i-- {
				if chat.IsPrimaryReplyRow(rows[i]) {
					idx = i
					break
				}
			}
			if idx < 0 {
				return jobResult{Err: apperr.Validation("invalid regenerate target", "no primary reply row exists")}
			}
			if !party.PartyEnabled(r.st.settings.Values) {
				return jobResult{Err: apperr.Validation("party is disabled for this chat", "party")}
			}
			ctx, serr := r.contextForExplicitParty(rows[:idx+1], rows[idx].Text, stages)
			if serr != nil {
				return jobResult{Err: serr}
			}
			opErr = r.m.chat.RegenerateParty(ctx, r.chatID, rows[idx].ID, stages)
		} else {
			lastBoundary := -1
			for i := range rows {
				if chat.IsBoundary(rows[i]) {
					lastBoundary = i
				}
			}
			if lastBoundary < 0 {
				return jobResult{Err: apperr.Validation("invalid regenerate target", "no turn boundary exists")}
			}
			boundaryID := rows[lastBoundary].ID
			switch {
			case len(stages) == 0:
				opErr = r.m.chat.RegeneratePrimary(r.ctx, r.chatID, boundaryID)
			default:
				opErr = r.m.chat.RegenerateTurn(r.ctx, r.chatID, boundaryID, stages)
			}
		}
		return r.finalizeRegenerate(opErr, rows)
	}

	idx := rowIndexByID(rows, keepThrough)
	if idx < 0 {
		return jobResult{Err: apperr.NotFound("chat row not found")}
	}
	row := rows[idx]
	if chat.IsBoundary(row) {
		opErr = r.m.chat.RegenerateTurn(r.ctx, r.chatID, row.ID, stages)
		return r.finalizeRegenerate(opErr, rows)
	}
	// R3 response-row target: the kept row must be a primary reply row.
	if !chat.IsPrimaryReplyRow(row) {
		return jobResult{Err: apperr.Validation("invalid regenerate target", "target row is not a primary reply row")}
	}
	if hasMain {
		return jobResult{Err: apperr.Validation("invalid regenerate target", "response target cannot regenerate the primary stage")}
	}
	if len(stages) == 0 {
		if !party.PartyEnabled(r.st.settings.Values) {
			return jobResult{Err: apperr.Validation("party is disabled for this chat", "party")}
		}
		plans, sel, serr := r.buildPartyPlan(rows[:idx+1], row.Text)
		if serr != nil {
			return jobResult{Err: serr}
		}
		if len(plans) == 0 {
			out := map[string]any{"stages": 0}
			if sel.DeferredNotice {
				out["deferred_notice"] = true
				r.st.deferredNotice = true
			}
			return jobResult{Outcome: out}
		}
		r.st.deferredNotice = sel.DeferredNotice
		ctx := withPartyPlan(r.ctx, &partyPlan{selection: sel, plans: plans})
		opErr = r.m.chat.RegenerateParty(ctx, r.chatID, row.ID, plans)
		return r.finalizeRegenerate(opErr, rows)
	}
	ctx, serr := r.contextForExplicitParty(rows[:idx+1], row.Text, stages)
	if serr != nil {
		return jobResult{Err: serr}
	}
	opErr = r.m.chat.RegenerateParty(ctx, r.chatID, row.ID, stages)
	return r.finalizeRegenerate(opErr, rows)
}

// finalizeRegenerate finalizes a regenerate/party action. When the run
// committed nothing, the chat manager restored the deleted tail; those rows are
// re-announced with one canonical commit so attached clients show them again.
func (r *replyRun) finalizeRegenerate(opErr error, before []chat.Row) jobResult {
	if r.st.replacedAfter != "" {
		after, err := r.m.chat.AllRows(r.settleCtx(), r.chatID)
		if err != nil {
			r.recordAttempt("", err)
			return r.finalizeResult(opErr)
		}
		restored := make([]EventRow, 0)
		for _, row := range after[rowIndexByID(after, r.st.replacedAfter)+1:] {
			// The kept ones were never gone.
			if rowIndexByID(before, row.ID) >= 0 && !slices.Contains(r.st.keptLater, row.ID) {
				restored = append(restored, RowToEventRow(row))
			}
		}
		if len(restored) > 0 {
			r.j.emitCommit("", restored)
		}
	}
	return r.finalizeResult(opErr)
}

// contextForExplicitParty computes the party selection for explicit party
// stages on a response target; the selection's deferred notice is propagated
// immediately to the reply outcome. Party-disabled chats reject explicit party
// stages with validation.
func (r *replyRun) contextForExplicitParty(rows []chat.Row, latestReply string, stages []chat.StagePlan) (context.Context, error) {
	if !party.PartyEnabled(r.st.settings.Values) {
		return nil, apperr.Validation("party is disabled for this chat", "party")
	}
	if r.m.party == nil {
		return nil, apperr.NotConfigured("party manager is not configured")
	}
	sel, err := r.m.party.Select(r.ctx, r.chatID, triggerContextForRows(r.chatID, rows, latestReply))
	if err != nil {
		return nil, err
	}
	r.st.deferredNotice = r.st.deferredNotice || sel.DeferredNotice
	return withPartyPlan(r.ctx, &partyPlan{selection: sel, plans: stages}), nil
}

// --- party action ---

func (r *replyRun) runParty(_ actionRecord) jobResult {
	var p partyPayload
	if err := decodePayloadMap(r.j.payloadMap(), &p); err != nil {
		return jobResult{Err: err}
	}
	if len(p.MemberIDs) > 0 {
		return r.runAskedMembers(p.MemberIDs, p.AfterRowID)
	}
	if p.World {
		return r.runWorldReaction(p.AfterRowID)
	}
	if !party.PartyEnabled(r.st.settings.Values) {
		return jobResult{Err: apperr.Validation("party is disabled for this chat", "party")}
	}
	if r.m.party == nil {
		return jobResult{Err: apperr.NotConfigured("party manager is not configured")}
	}
	rows, err := r.m.chat.AllRows(r.ctx, r.chatID)
	if err != nil {
		return jobResult{Err: err}
	}
	if len(rows) == 0 {
		return jobResult{Err: apperr.New(apperr.CodeGenerateRequired, "nothing to generate party after", nil)}
	}
	lastBoundary := -1
	for i := range rows {
		if chat.IsBoundary(rows[i]) {
			lastBoundary = i
		}
	}
	// R3 requires a primary reply row in the current tail; an empty tail
	// (newest row is a boundary) is refused and never writes party rows
	// without a primary.
	if lastBoundary == len(rows)-1 {
		return jobResult{Err: apperr.New(apperr.CodeGenerateRequired, "no reply row to regenerate party after", nil)}
	}
	var targetPrimary *chat.Row
	for i := len(rows) - 1; i > lastBoundary; i-- {
		if chat.IsPrimaryReplyRow(rows[i]) {
			row := rows[i]
			targetPrimary = &row
			break
		}
	}
	if targetPrimary == nil {
		return jobResult{Err: apperr.New(apperr.CodeGenerateRequired, "no reply row to regenerate party after", nil)}
	}
	idx := rowIndexByID(rows, targetPrimary.ID)
	selRows := rows[:idx+1]
	latestReply := targetPrimary.Text
	plans, sel, err := r.buildPartyPlan(selRows, latestReply)
	if err != nil {
		return jobResult{Err: err}
	}
	if len(plans) == 0 {
		out := map[string]any{"stages": 0}
		if sel.DeferredNotice {
			out["deferred_notice"] = true
			r.st.deferredNotice = true
		}
		return jobResult{Outcome: out}
	}
	r.st.deferredNotice = sel.DeferredNotice
	ctx := withPartyPlan(r.ctx, &partyPlan{selection: sel, plans: plans})
	opErr := r.m.chat.RegenerateParty(ctx, r.chatID, targetPrimary.ID, plans)
	return r.finalizeRegenerate(opErr, rows)
}

// runAskedMembers lets the members the user picked reply to the latest turn as
// it stands. Nothing is replaced, and no switch of the party has a say.
func (r *replyRun) runAskedMembers(memberIDs []string, afterRowID string) jobResult {
	if r.m.party == nil {
		return jobResult{Err: apperr.NotConfigured("party manager is not configured")}
	}
	sel, err := r.m.party.SelectAsked(r.ctx, r.chatID, memberIDs)
	if err != nil {
		return jobResult{Err: err}
	}
	if afterRowID != "" {
		rows, err := r.m.chat.AllRows(r.ctx, r.chatID)
		if err != nil {
			return jobResult{Err: err}
		}
		r.st.mayPass = memberSpokeSinceUser(rows)
		sel = sel.InTurn()
	}
	plans := r.stagePlansForSelection(sel, "")
	ctx := withPartyPlan(r.ctx, &partyPlan{selection: sel, plans: plans})
	return r.finalizeResult(r.m.chat.AddPartyReplies(ctx, r.chatID, plans, afterRowID))
}

// memberSpokeSinceUser reports whether a member wrote after the user's newest
// message. Until then a party chat owes the user an answer, so none may be
// silent; the same holds for the start of the chat.
func memberSpokeSinceUser(rows []chat.Row) bool {
	for _, row := range slices.Backward(rows) {
		if row.Role == "user" {
			return false
		}
		if row.MemberID != "" && row.Origin != "universe" {
			return true
		}
	}
	return false
}

// runWorldReaction is one turn of the universe in a party chat.
func (r *replyRun) runWorldReaction(afterRowID string) jobResult {
	if r.m.party == nil {
		return jobResult{Err: apperr.NotConfigured("party manager is not configured")}
	}
	sel, err := r.m.party.SelectWorld(r.ctx, r.chatID)
	if err != nil {
		return jobResult{Err: err}
	}
	snap, err := r.m.promptSource.Snapshot(r.ctx, r.chatID)
	if err != nil {
		return jobResult{Err: err}
	}
	plans := r.stagePlansForSelection(sel, universeDisplayName(snap))
	ctx := withPartyPlan(r.ctx, &partyPlan{selection: sel, plans: plans})
	return r.finalizeResult(r.m.chat.AddPartyReplies(ctx, r.chatID, plans, afterRowID))
}

// runRewrite writes a new version of one party reply. Pressing for it is asking
// that member, so it runs as an asked reply: no switch has a say, and a member
// that answers with nothing leaves the reply as it is.
func (r *replyRun) runRewrite(rowID string) jobResult {
	if r.m.party == nil {
		return jobResult{Err: apperr.NotConfigured("party manager is not configured")}
	}
	row, err := r.m.chat.GetRow(r.ctx, r.chatID, rowID)
	if err != nil {
		return jobResult{Err: err}
	}
	if row.Origin != "party" || row.MemberID == "" {
		return jobResult{Err: apperr.Validation("invalid regenerate target", "row_id is not the reply of one party member")}
	}
	sel, err := r.m.party.SelectAsked(r.ctx, r.chatID, []string{row.MemberID})
	if err != nil {
		return jobResult{Err: err}
	}
	plans := r.stagePlansForSelection(sel, "")
	ctx := withPartyPlan(r.ctx, &partyPlan{selection: sel, plans: plans})
	res := r.finalizeResult(r.m.chat.RewritePartyReply(ctx, r.chatID, rowID, plans[0]))
	res.Outcome["row_id"] = rowID
	return res
}

// buildPartyPlan runs party selection over rows for a party action or an
// empty-stages response-target regenerate and builds the ordered stage plans.
func (r *replyRun) buildPartyPlan(rows []chat.Row, latestReply string) ([]chat.StagePlan, party.Selection, error) {
	if r.m.party == nil {
		return nil, party.Selection{}, apperr.NotConfigured("party manager is not configured")
	}
	sel, err := r.m.party.Select(r.ctx, r.chatID, triggerContextForRows(r.chatID, rows, latestReply))
	if err != nil {
		return nil, party.Selection{}, err
	}
	r.st.deferredNotice = r.st.deferredNotice || sel.DeferredNotice
	universeAuthor := ""
	if selectionHasUniverseCall(sel) {
		snap, serr := r.m.promptSource.Snapshot(r.ctx, r.chatID)
		if serr != nil {
			return nil, party.Selection{}, serr
		}
		universeAuthor = universeDisplayName(snap)
	}
	plans := r.stagePlansForSelection(sel, universeAuthor)
	return plans, sel, nil
}

// --- StageRunner (RunStages) ---

// RunStages implements chat.StageRunner for generation jobs. The job context
// created by runReplyJob carries the job pointer and shared run state; chat
// operations pass it through unchanged after releasing their session.
func (m *Manager) RunStages(ctx context.Context, req chat.StageRunRequest) error {
	if m.chat == nil || m.scroll == nil || m.promptSource == nil || m.providers == nil {
		return apperr.NotConfigured("reply pipeline is not configured")
	}
	j := jobFromContext(ctx)
	if j == nil {
		return apperr.NotConfigured("reply stage runner requires a generation job context")
	}
	st := replyStateFrom(ctx)
	if st == nil {
		settings, err := m.chat.GetSettings(ctx, req.ChatID)
		if err != nil {
			return err
		}
		st = &runState{settings: settings}
	}
	r := &replyRun{m: m, j: j, ctx: ctx, chatID: req.ChatID, st: st, priorVariants: req.PriorVariants, priorRowIDs: req.PriorRowIDs, priorMarks: req.PriorMarks, extendRowID: req.ExtendRowID, rewriteRowID: req.RewriteRowID, laterRowIDs: req.LaterRowIDs}
	return r.runStageRequest(req)
}

func (r *replyRun) runStageRequest(req chat.StageRunRequest) error {
	if req.Operation == "regenerate" && req.RewriteRowID == "" {
		r.st.replacedAfter, r.st.keptLater = req.KeepThroughRowID, req.LaterRowIDs
	}
	var mainPlan *chat.StagePlan
	for i := range req.Stages {
		if req.Stages[i].Stage == promptscope.StageMain {
			p := req.Stages[i]
			mainPlan = &p
			break
		}
	}
	if mainPlan != nil {
		if err := r.runPrimaryStage(req, *mainPlan); err != nil {
			return err
		}
		if r.st.canceled || r.ctx.Err() != nil {
			r.st.canceled = true
			return context.Canceled
		}
		if r.st.mainCommitted && r.st.mainRowID != "" {
			return r.runPhaseStages(req, r.st.mainRowID, req.PrimaryPosition, true)
		}
		return nil
	}
	if len(req.AnswersRowIDs) > 0 {
		r.earlierRowIDs = req.AnswersRowIDs[1:]
		return r.runPhaseStages(req, req.AnswersRowIDs[0], req.PrimaryPosition, false)
	}
	primaryRef := firstNonEmptyString(req.KeepThroughRowID, req.TailRowID, req.BoundaryID)
	return r.runPhaseStages(req, primaryRef, req.PrimaryPosition, false)
}

func (r *replyRun) runPrimaryStage(req chat.StageRunRequest, plan chat.StagePlan) error {
	resolved, err := r.m.resolveConnection(r.ctx, ConnectionQuery{ChatID: r.chatID, CallKind: CallScene})
	if err != nil {
		r.discardPlaceholder(promptscope.StageMain)
		return err
	}
	if r.ctx.Err() != nil {
		r.discardPlaceholder(promptscope.StageMain)
		r.st.canceled = true
		return context.Canceled
	}
	snap, err := r.m.promptSource.SnapshotWithout(r.ctx, r.chatID, r.laterRowIDs)
	if err != nil {
		r.discardPlaceholder(promptscope.StageMain)
		return err
	}
	snap.FinalInstruction = joinNonEmpty("\n\n", snap.FinalInstruction, r.st.direction)
	engine := compileRules(snap)
	profile := resolved.Profile.Normalized()
	win := scroll.Window{
		ChatID:   r.chatID,
		ConnID:   resolved.ConnectionID,
		Surface:  scroll.SurfaceForProfile(profile),
		Grouping: resolved.Grouping,
		Profile:  profile,
		ScopeID:  promptscope.ScopeMain,
	}
	refID := firstNonEmptyString(req.BoundaryID, req.KeepThroughRowID, req.TailRowID)
	if req.Operation == "continue" || refID == "" || !isUserMessage(snap.Rows, refID) {
		// The newest message is a reply or greeting, so it stays in the history
		// and the continue instruction asks for what comes next.
		win.Main = scroll.Main{Kind: scroll.MainContinue, Text: snap.ContinueInstruction}
	} else {
		win.Main = scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []string{refID}}
	}
	payload, err := r.m.scroll.Pull(r.ctx, snapshotSource{snap: snap}, scroll.PullRequest{Window: win, Connection: resolved.Scroll})
	if err != nil {
		r.discardPlaceholder(promptscope.StageMain)
		return err
	}
	expand := commandMacroExpander(snap, "")
	rules := buildRenderRules(snap, engine, "", regex.TargetUserMessage)
	onOpen := func() error {
		if req.BoundaryID != "" {
			r.j.setTurnID(req.BoundaryID)
		}
		positions := r.startPositions(req)
		reserved := []ReservedTarget{{
			Stage:    promptscope.StageMain,
			Member:   plan.MemberID,
			Position: req.PrimaryPosition,
		}}
		r.emitStart(req, positions, reserved)
		r.j.emitStageStart(promptscope.StageMain)
		r.st.mainStarted = true
		return nil
	}
	return r.executeMainStage(mainStageOpts{
		plan:                plan,
		operation:           req.Operation,
		win:                 win,
		resolved:            resolved,
		snap:                snap,
		payload:             payload,
		engine:              engine,
		rules:               rules,
		responseTarget:      regex.TargetToUserResponse,
		allowDB:             allowDBFor(r.st.settings, req.Operation),
		expand:              expand,
		onOpen:              onOpen,
		dropReservedOnAbort: true,
	})
}

func isUserMessage(rows []scroll.Row, id string) bool {
	for _, row := range rows {
		if row.ID == id {
			return row.Role == "user"
		}
	}
	return false
}

// startPositions maps known stage names to their reserved positions for the
// start event. Non-main plans carry concrete positions only when a selection
// was precomputed; automatic phase slots are reserved later.
func (r *replyRun) startPositions(req chat.StageRunRequest) map[string]int64 {
	positions := map[string]int64{}
	for _, plan := range req.Stages {
		if plan.Stage == promptscope.StageMain {
			positions[plan.Stage] = req.PrimaryPosition
		}
	}
	if pp := partyPlanFromCtx(r.ctx); pp != nil {
		for stage, pos := range selectionSlotPositions(pp.selection, req.PrimaryPosition) {
			positions[stage] = pos
		}
	}
	return positions
}

func (r *replyRun) emitStart(req chat.StageRunRequest, positions map[string]int64, reserved []ReservedTarget) {
	stages := make([]StageSpec, 0, len(req.Stages))
	for _, plan := range req.Stages {
		role := plan.Role
		if role == "" {
			role = "assistant"
		}
		stages = append(stages, StageSpec{
			Stage:    plan.Stage,
			Kind:     plan.Kind,
			Role:     role,
			Author:   plan.Author,
			MemberID: plan.MemberID,
			Origin:   plan.Origin,
			Position: positions[plan.Stage],
		})
	}
	r.j.emitStart(StartPayload{
		JobID:            r.j.jobID(),
		ActionID:         r.j.actionID(),
		ChatID:           r.chatID,
		Operation:        req.Operation,
		Stages:           stages,
		Reserved:         reserved,
		BoundaryID:       req.BoundaryID,
		BoundaryPosition: req.BoundaryPosition,
		PrimaryPosition:  req.PrimaryPosition,
		KeepThroughRowID: req.KeepThroughRowID,
		TailRowID:        req.TailRowID,
		ExtendRowID:      req.ExtendRowID,
	})
}

func (r *replyRun) emitSendStart(start chat.SendStart) {
	positions := map[string]int64{promptscope.StageMain: start.Request.PrimaryPosition}
	reserved := []ReservedTarget{{
		Stage:    promptscope.StageMain,
		Position: start.Request.PrimaryPosition,
	}}
	r.emitStart(start.Request, positions, reserved)
}

// --- main stage execution ---

type mainStageOpts struct {
	plan                chat.StagePlan
	operation           string
	win                 scroll.Window
	resolved            ResolvedConnection
	snap                scroll.Snapshot
	payload             scroll.Payload
	engine              *regex.Engine
	rules               scroll.RenderRules
	responseTarget      string
	allowDB             bool
	expand              func(string) string
	onOpen              func() error
	dropReservedOnAbort bool
}

// commitMainRow settles the main stage with text, the transformed form of raw.
func (r *replyRun) commitMainRow(o mainStageOpts, raw, text string, cutOff bool) (chat.Row, error) {
	if r.extendRowID != "" {
		// The transform trims; the model's own spacing joins the two parts.
		text = raw[:len(raw)-len(strings.TrimLeftFunc(raw, unicode.IsSpace))] + text
	}
	plan := o.plan
	role := strings.TrimSpace(plan.Role)
	if role == "" {
		role = "assistant"
	}
	phase := plan.Meta.Phase
	if phase == "" {
		if o.operation == "continue" {
			phase = "continue"
		} else {
			phase = "reply"
		}
	}
	row, _, err := r.m.chat.SettleStage(r.settleCtx(), r.chatID, promptscope.StageMain, chat.StageCommitInput{
		Text:     text,
		Role:     role,
		Author:   plan.Author,
		MemberID: plan.MemberID,
		Origin:   plan.Origin,
		Meta:     chat.RowMeta{Phase: phase, JobID: r.j.jobID()},

		PriorVariants: r.priorVariants,
		PriorRowIDs:   r.priorRowIDs,
		PriorMarks:    r.priorMarks,
		ExtendRowID:   r.extendRowID,
		CutOff:        cutOff,
	})
	if err != nil {
		return chat.Row{}, err
	}
	r.j.emitCommit(promptscope.StageMain, []EventRow{RowToEventRow(row)})
	return row, nil
}

func (r *replyRun) executeMainStage(o mainStageOpts) error {
	stage := promptscope.StageMain
	gate := newStreamGate(o.engine, r.m.actionTags, o.responseTarget, false, r.j, stage)
	messages := providerMessages(o.payload, o.rules)
	res := r.streamStageMessages(o.resolved, messages, o.payload, gate, o.onOpen,
		provider.CallTag{Purpose: "reply", Operation: o.operation, Stage: stage})
	if r.extendRowID != "" {
		// The provider's chain holds the reply as two messages, the chat as
		// one, so the next request must not continue that chain.
		res.responseID = ""
	}
	mainReq := func(body string, out commands.ResponseOutput, rowID string) {
		r.postCommit(stage, body, out, "", true, r.st.mainErr != nil, mainReplyContext(rowID))
	}

	if res.canceled || res.err != nil || res.cutOff {
		res.raw = r.cutInterrupted(o.engine, res.raw, o.responseTarget)
	}

	if res.canceled {
		r.st.canceled = true
		if strings.TrimSpace(res.raw) != "" {
			out := r.finalTransform(res.raw, o.engine, o.responseTarget, o.expand, o.allowDB)
			gate.FinalSync(out.Text)
			gate.Flush()
			if strings.TrimSpace(out.Text) != "" {
				row, cerr := r.commitMainRow(o, res.raw, out.Text, false)
				if cerr != nil {
					// Canceled commit failure still settles the started main
					// stage with exactly one error terminal and attempt error.
					r.recordAttempt(stage, cerr)
					ccode, cmsg := errorCodeMessage(cerr)
					if r.st.mainStarted {
						r.discardPlaceholder(stage)
						r.j.emitStageTerminal(stage, "error", ccode, cmsg)
					}
					if r.st.mainStarted && res.responseID != "" {
						r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
					}
					r.st.mainErr = cerr
					return context.Canceled
				}
				r.st.mainCommitted = true
				r.st.mainRow = row
				r.st.mainRowID = row.ID
				if r.st.mainStarted {
					r.j.emitStageTerminal(stage, "done", "", "")
				}
				if r.st.mainStarted && res.responseID != "" {
					r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
				}
				mainReq(res.raw, out, row.ID)
				return context.Canceled
			}
			if r.st.mainStarted {
				r.discardPlaceholder(stage)
				r.j.emitStageTerminal(stage, "remove", "", "")
			}
			if r.st.mainStarted && res.responseID != "" {
				r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
			}
			mainReq(res.raw, out, "")
			return context.Canceled
		} else if r.st.mainStarted {
			gate.FinalSync("")
			gate.Flush()
			r.discardPlaceholder(stage)
			r.j.emitStageTerminal(stage, "remove", "", "")
		} else if o.dropReservedOnAbort {
			r.discardPlaceholder(stage)
		}
		if r.st.mainStarted && res.responseID != "" {
			r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
		}
		return context.Canceled
	}

	if res.err != nil {
		err := res.err
		r.st.mainErr = err
		code, msg := errorCodeMessage(err)
		if strings.TrimSpace(res.raw) != "" {
			out := r.finalTransform(res.raw, o.engine, o.responseTarget, o.expand, o.allowDB)
			gate.FinalSync(out.Text)
			gate.Flush()
			if strings.TrimSpace(out.Text) != "" {
				row, cerr := r.commitMainRow(o, res.raw, out.Text, false)
				if cerr != nil {
					r.recordAttempt(stage, err)
					r.recordAttempt(stage, cerr)
					ccode, cmsg := errorCodeMessage(cerr)
					if r.st.mainStarted {
						r.discardPlaceholder(stage)
						r.j.emitStageTerminal(stage, "error", ccode, cmsg)
					}
					r.st.mainErr = cerr
					return cerr
				}
				r.st.mainCommitted = true
				r.st.mainRow = row
				r.st.mainRowID = row.ID
				if r.st.mainStarted {
					r.j.emitStageTerminal(stage, "done", "", "")
				}
				if res.responseID != "" && r.st.mainStarted {
					r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
				}
				r.j.addAttemptError(stage, code, msg)
				mainReq(res.raw, out, row.ID)
				return err
			}
			// Failure with suppressed visible output: no row commits, but the
			// collected commands/action-tag handlers still run once after the
			// failed attempt (failures never fail the reply).
			if r.st.mainStarted {
				r.discardPlaceholder(stage)
				r.j.emitStageTerminal(stage, "error", code, msg)
			} else if o.dropReservedOnAbort {
				r.discardPlaceholder(stage)
			}
			r.j.addAttemptError(stage, code, msg)
			if r.st.mainStarted && res.responseID != "" {
				r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
			}
			mainReq(res.raw, out, "")
			return err
		}
		if r.st.mainStarted {
			gate.FinalSync("")
			gate.Flush()
			r.discardPlaceholder(stage)
			r.j.emitStageTerminal(stage, "error", code, msg)
		} else if o.dropReservedOnAbort {
			r.discardPlaceholder(stage)
		}
		r.j.addAttemptError(stage, code, msg)
		if r.st.mainStarted && res.responseID != "" {
			r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
		}
		return err
	}

	// Success.
	out := r.finalTransform(res.raw, o.engine, o.responseTarget, o.expand, o.allowDB)
	gate.FinalSync(out.Text)
	gate.Flush()
	if strings.TrimSpace(out.Text) == "" {
		var cutErr error
		if res.cutOff {
			// Only hidden text, such as thinking, came before the limit.
			cutErr = emptyReplyError("length")
			r.recordAttempt(stage, cutErr)
			r.st.mainErr = cutErr
		}
		if r.st.mainStarted {
			r.discardPlaceholder(stage)
			if cutErr != nil {
				code, msg := errorCodeMessage(cutErr)
				r.j.emitStageTerminal(stage, "error", code, msg)
			} else {
				r.j.emitStageTerminal(stage, "remove", "", "")
			}
		} else if o.dropReservedOnAbort {
			r.discardPlaceholder(stage)
		}
		if res.responseID != "" && r.st.mainStarted {
			r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
		}
		mainReq(res.raw, out, "")
		return cutErr
	}
	row, err := r.commitMainRow(o, res.raw, out.Text, res.cutOff)
	if err != nil {
		code, msg := errorCodeMessage(err)
		r.recordAttempt(stage, err)
		if r.st.mainStarted {
			r.discardPlaceholder(stage)
			r.j.emitStageTerminal(stage, "error", code, msg)
		} else if o.dropReservedOnAbort {
			r.discardPlaceholder(stage)
		}
		r.st.mainErr = err
		return err
	}
	r.st.mainCommitted = true
	r.st.mainRow = row
	r.st.mainRowID = row.ID
	if r.st.mainStarted {
		r.j.emitStageTerminal(stage, "done", "", "")
	}
	if res.responseID != "" && r.st.mainStarted {
		r.recordResponse(o.win, o.snap, o.resolved.Scroll, res.responseID)
	}
	mainReq(res.raw, out, row.ID)
	return nil
}
