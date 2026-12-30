package generation

// phases.go owns party/universe stage execution after the primary commit (or
// for R3/R5 party actions without a new primary): selection trigger context,
// presence, slot reservation/rollback, grouped/individual output policy,
// universe reactions, and post-commit side effects.

import (
	"context"
	"errors"
	"fmt"
	"hash/fnv"
	"slices"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/party"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
)

// triggerContextForRows derives deterministic turn counters from committed
// rows: Any and Round count boundary rows (turns); Universe counts primary
// scene replies (assistant, normal origin, no member). The seed is stable for
// retries of a chat turn and differs across chats and later turns. LastSpoke
// stops at the newest primary reply, so a regenerate, whatever party replies it
// replaces or keeps, picks from the state the turn started with. So does
// Story.LastPlaced, which leaves out replies the user asked for.
func triggerContextForRows(chatID string, rows []chat.Row, latestReply string) party.TriggerContext {
	boundaries := 0
	primaryReplies := 0
	newestReply := len(rows)
	for i, row := range rows {
		if chat.IsBoundary(row) {
			boundaries++
		}
		if chat.IsPrimaryReplyRow(row) {
			primaryReplies++
			newestReply = i
		}
	}
	lastSpoke := map[string]int{}
	lastPlaced := map[string]int{}
	story := make([]lore.Turn, 0, newestReply+1)
	for i, row := range rows[:newestReply] {
		switch {
		case row.Origin == "party" && row.MemberID != "":
			lastSpoke[row.MemberID] = i + 1
			if !row.Meta.Asked {
				lastPlaced[row.MemberID] = lore.UniverseReplyCount(story) - 1
			}
		case row.Origin != "party" && row.Origin != "universe":
			story = append(story, lore.Turn{ID: row.ID, Text: row.Text, Role: row.Role, Origin: row.Origin})
		}
	}
	replies := lore.UniverseReplyCount(story)
	story = append(story, lore.Turn{Role: "assistant", Text: latestReply})
	h := fnv.New64a()
	_, _ = h.Write([]byte(chatID))
	seed := h.Sum64() ^ (uint64(boundaries) << 32) ^ uint64(primaryReplies)
	if seed == 0 {
		seed = 1
	}
	return party.TriggerContext{
		Counts:    party.TurnCounts{Universe: primaryReplies, Round: boundaries, Any: boundaries},
		Story:     lore.Context{Chat: story, ReplyCount: replies, LastPlaced: lastPlaced},
		LastSpoke: lastSpoke,
		Seed:      int64(seed),
	}
}

func selectionHasUniverseCall(sel party.Selection) bool {
	if len(sel.Reacting) == 0 {
		return false
	}
	return sel.UniverseMode == party.UniverseReactionGrouped || sel.UniverseMode == party.UniverseReactionIndividual
}

func selectionSlotPositions(sel party.Selection, mainPosition int64) map[string]int64 {
	positions := map[string]int64{}
	partySlots := party.PartyStageSlots(mainPosition, sel.Members, sel.Grouped)
	for _, slot := range partySlots {
		positions[slot.Stage] = slot.Position
	}
	for _, slot := range party.UniverseStageSlots(mainPosition, len(partySlots), sel.UniverseMode, sel.Reacting) {
		positions[slot.Stage] = slot.Position
	}
	return positions
}

func findMemberByID(members []party.Member, id string) party.Member {
	for _, m := range members {
		if m.ID == id {
			return m
		}
	}
	return party.Member{ID: id}
}

func memberIDs(members []party.Member) []string {
	out := make([]string, 0, len(members))
	for _, m := range members {
		if id := strings.TrimSpace(m.ID); id != "" {
			out = append(out, id)
		}
	}
	return out
}

// phaseCall is one executable party/universe stage call.
type phaseCall struct {
	stage           string
	kind            string // party | universe
	callKind        CallKind
	grouped         bool
	members         []party.Member
	sticky          bool
	asked           bool // named by the action, not selected by the turn
	mayLeave        bool // OFFSTAGE takes the member off stage
	inTurn          bool // waits for the replies before it and sees them
	scopeID         string
	position        int64
	slotMemberID    string
	plan            chat.StagePlan
	presenceChanges map[string]bool
}

func (r *replyRun) buildPhaseCalls(sel party.Selection, mainPosition int64) []phaseCall {
	partySlots := party.PartyStageSlots(mainPosition, sel.Members, sel.Grouped)
	universeSlots := party.UniverseStageSlots(mainPosition, len(partySlots), sel.UniverseMode, sel.Reacting)
	calls := make([]phaseCall, 0, len(partySlots)+len(universeSlots))
	for _, slot := range partySlots {
		if slot.Stage == promptscope.StagePartyGroup {
			members := append([]party.Member(nil), sel.Members...)
			sticky := false
			for _, m := range members {
				if m.TriggerMode == party.TriggerModeSticky {
					sticky = true
					break
				}
			}
			plan := chat.StagePlan{
				Stage: slot.Stage, Kind: "party", Role: "assistant", Origin: "party",
				Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID()},
			}
			calls = append(calls, phaseCall{
				stage: slot.Stage, kind: "party", callKind: CallPartyGroup, grouped: true,
				members: members, sticky: sticky, scopeID: promptscope.ScopePartyGroup, position: slot.Position,
				plan: plan,
			})
			continue
		}
		member := findMemberByID(sel.Members, slot.MemberID)
		plan := chat.StagePlan{
			Stage: slot.Stage, Kind: "party", Role: "assistant", Author: member.Name,
			MemberID: member.ID, Origin: "party", Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID()},
		}
		calls = append(calls, phaseCall{
			stage: slot.Stage, kind: "party", callKind: CallPartyMember,
			members: []party.Member{member}, asked: sel.Asked, mayLeave: !sel.Asked || sel.TakesTurn,
			inTurn: sel.ResponseMode == party.ResponseSequential,
			// Only the sticky instruction offers to leave the scene.
			sticky:  !sel.Asked && member.TriggerMode == party.TriggerModeSticky,
			scopeID: promptscope.PartyScope(member.ID), position: slot.Position,
			slotMemberID: member.ID, plan: plan,
		})
	}
	for _, slot := range universeSlots {
		if sel.UniverseMode == party.UniverseReactionIndividual {
			member := findMemberByID(sel.Reacting, slot.MemberID)
			plan := chat.StagePlan{
				Stage: slot.Stage, Kind: "universe", Role: "assistant", MemberID: member.ID,
				Origin: "universe", Meta: chat.RowMeta{Phase: "universe", JobID: r.j.jobID()},
			}
			calls = append(calls, phaseCall{
				stage: slot.Stage, kind: "universe", callKind: CallUniverseIndividual,
				members: []party.Member{member}, scopeID: promptscope.UniversePartyScope(member.ID),
				position: slot.Position, slotMemberID: member.ID, plan: plan,
			})
			continue
		}
		plan := chat.StagePlan{
			Stage: slot.Stage, Kind: "universe", Role: "assistant", Origin: "universe",
			Meta: chat.RowMeta{Phase: "universe", JobID: r.j.jobID()},
		}
		calls = append(calls, phaseCall{
			stage: slot.Stage, kind: "universe", callKind: CallUniverseGrouped, grouped: true,
			members: append([]party.Member(nil), sel.Reacting...), scopeID: promptscope.ScopeUniversePartyGroup,
			position: slot.Position, plan: plan,
		})
	}
	return calls
}

// stagePlansForSelection builds the ordered chat plan list for a selection
// (same order/names as the reserved party/universe slots).
func (r *replyRun) stagePlansForSelection(sel party.Selection, universeAuthor string) []chat.StagePlan {
	calls := r.buildPhaseCalls(sel, 0)
	plans := make([]chat.StagePlan, 0, len(calls))
	for _, call := range calls {
		plan := call.plan
		if plan.Origin == "universe" && universeAuthor != "" {
			plan.Author = universeAuthor
		}
		plans = append(plans, plan)
	}
	return plans
}

func hasOnlyMainStages(stages []chat.StagePlan) bool {
	if len(stages) == 0 {
		return false
	}
	for _, plan := range stages {
		if plan.Stage != promptscope.StageMain {
			return false
		}
	}
	return true
}

func mergeStagePlan(base, override chat.StagePlan) chat.StagePlan {
	if override.Role != "" {
		base.Role = override.Role
	}
	if override.Author != "" {
		base.Author = override.Author
	}
	if override.MemberID != "" && base.MemberID == "" {
		base.MemberID = override.MemberID
	}
	if override.Origin != "" {
		base.Origin = override.Origin
	}
	if override.Meta.Phase != "" {
		base.Meta.Phase = override.Meta.Phase
	}
	if override.Meta.JobID != "" {
		base.Meta.JobID = override.Meta.JobID
	}
	return base
}

// filterCallsToRequest restricts calls to the explicitly requested stage plans
// in request order and merges plan metadata for concrete stage names.
//   - An empty stages list keeps every selection call (automatic party round).
//   - "main" alone (or alongside nothing else) yields no phase calls: main-only
//     regenerate never runs automatic party/universe stages.
//   - "party" is an alias expanding to every selected party/universe call in
//     selection order (party member/group stages and universe reactions).
//   - Concrete stage names (party:<memberId>, party:group, universe:<n>) match
//     exactly; a requested stage absent from the selection is recorded as an
//     attempt error and skipped.
//
// Duplicate calls (for example party alias + a concrete name) are emitted once.
func (r *replyRun) filterCallsToRequest(calls []phaseCall, stages []chat.StagePlan) []phaseCall {
	if len(stages) == 0 {
		return calls
	}
	byStage := make(map[string]phaseCall, len(calls))
	for _, call := range calls {
		byStage[call.stage] = call
	}
	out := make([]phaseCall, 0, len(calls))
	used := make(map[string]bool, len(calls))
	addCall := func(call phaseCall, override *chat.StagePlan) {
		if used[call.stage] {
			return
		}
		used[call.stage] = true
		if override != nil {
			call.plan = mergeStagePlan(call.plan, *override)
		}
		out = append(out, call)
	}
	for _, plan := range stages {
		name := strings.TrimSpace(plan.Stage)
		switch name {
		case promptscope.StageMain:
			continue
		case "party":
			for _, call := range calls {
				addCall(call, nil)
			}
		default:
			call, ok := byStage[name]
			if !ok {
				r.j.addAttemptError(name, string(apperr.CodeValidation), "stage plan does not match party selection")
				continue
			}
			p := plan
			addCall(call, &p)
		}
	}
	return out
}

// filterPresenceSelection restricts sticky presence changes to members that
// are actually part of the filtered calls, so filtered-out/failed slots never
// persist presence.
func filterPresenceSelection(sel party.Selection, calls []phaseCall) party.Selection {
	if len(sel.PresenceChanges) == 0 {
		return sel
	}
	allowed := make(map[string]bool, len(calls))
	for _, call := range calls {
		for _, m := range call.members {
			if id := strings.TrimSpace(m.ID); id != "" {
				allowed[id] = true
			}
		}
	}
	filtered := make(map[string]bool, len(sel.PresenceChanges))
	for id, entering := range sel.PresenceChanges {
		if allowed[strings.TrimSpace(id)] {
			filtered[id] = entering
		}
	}
	sel.PresenceChanges = filtered
	return sel
}

func (r *replyRun) runPhaseStages(req chat.StageRunRequest, primaryRef string, mainPosition int64, hasMain bool) error {
	r.primaryRowID = primaryRef
	pp := partyPlanFromCtx(r.ctx)
	// A planned selection was checked by the action that made it.
	if pp == nil && !party.PartyEnabled(r.st.settings.Values) {
		return nil
	}
	// Explicit stage filtering applies to regenerate operations; send/continue
	// run the automatic party/universe selection (their single main plan is
	// the primary stage itself, not a stage filter).
	requested := req.Stages
	if req.Operation != "regenerate" {
		requested = nil
	}
	// Main-only explicit regenerate never runs automatic party/universe calls.
	if hasOnlyMainStages(requested) {
		return nil
	}
	if !hasMain && strings.TrimSpace(primaryRef) == "" {
		return nil
	}
	if r.m.party == nil {
		if pp != nil {
			return apperr.NotConfigured("party manager is not configured")
		}
		return nil
	}
	var (
		sel   party.Selection
		calls []phaseCall
	)
	if pp != nil {
		sel = pp.selection
		calls = r.buildPhaseCalls(sel, mainPosition)
		calls = r.filterCallsToRequest(calls, requested)
	} else {
		rows, err := r.m.chat.AllRows(r.ctx, r.chatID)
		if err != nil {
			r.recordAttempt("party", err)
			return nil
		}
		// The full chat row read drives trigger counts and latest-reply
		// resolution; long chats are never truncated to a newest page.
		latestReply := ""
		if hasMain && r.st.mainRowID != "" {
			latestReply = r.st.mainRow.Text
		} else {
			latestReply = newestPrimaryReplyText(rows)
		}
		selected, err := r.m.party.Select(r.ctx, r.chatID, triggerContextForRows(r.chatID, rows, latestReply))
		if err != nil {
			r.recordAttempt("party", err)
			return nil
		}
		sel = selected
		calls = r.buildPhaseCalls(sel, mainPosition)
		calls = r.filterCallsToRequest(calls, requested)
	}
	filteredPresence := filterPresenceSelection(sel, calls).PresenceChanges
	for i := range calls {
		calls[i].presenceChanges = map[string]bool{}
		for _, member := range calls[i].members {
			if filteredPresence[member.ID] {
				calls[i].presenceChanges[member.ID] = true
			}
		}
	}
	r.st.deferredNotice = r.st.deferredNotice || sel.DeferredNotice
	if len(calls) == 0 {
		return nil
	}
	// A new version keeps the position of its row, which the chat reserved.
	if r.rewriteRowID == "" {
		if err := r.placePhaseCalls(calls, mainPosition); err != nil {
			return err
		}
	}
	defer r.discardReservedCalls(calls)
	stages := make([]string, len(calls))
	for i, call := range calls {
		stages[i] = call.stage
	}
	r.j.planStages(stages)
	if !hasMain {
		if req.BoundaryID != "" {
			r.j.setTurnID(req.BoundaryID)
		}
		r.emitPhaseStart(req, calls)
	}
	if r.ctx.Err() != nil {
		r.st.canceled = true
		return context.Canceled
	}
	// Party replies finish before universe reactions start, so reactions see
	// them all.
	for start := 0; start < len(calls); {
		end := start + 1
		for end < len(calls) && calls[end].kind == calls[start].kind {
			end++
		}
		if start > 0 && calls[start].kind == "universe" && len(r.partyRowIDs) == 0 {
			// The whole party stayed silent, so there is nothing to react to.
			for _, call := range calls[start:end] {
				r.discardPlaceholder(call.stage)
				r.j.emitStageTerminal(call.stage, "remove", "", "")
			}
			return nil
		}
		if err := r.runPhaseBatch(calls[start:end], primaryRef); err != nil {
			return err
		}
		start = end
	}
	return nil
}

func (r *replyRun) emitPhaseStart(req chat.StageRunRequest, calls []phaseCall) {
	stages := make([]StageSpec, 0, len(calls))
	reserved := make([]ReservedTarget, 0, len(calls))
	for _, call := range calls {
		role := call.plan.Role
		if role == "" {
			role = "assistant"
		}
		stages = append(stages, StageSpec{
			Stage:    call.stage,
			Kind:     call.plan.Kind,
			Role:     role,
			Author:   call.plan.Author,
			MemberID: call.plan.MemberID,
			Origin:   call.plan.Origin,
			Position: call.position,
		})
		reserved = append(reserved, ReservedTarget{
			Stage:    call.stage,
			Member:   call.plan.MemberID,
			Position: call.position,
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
		RewriteRowID:     req.RewriteRowID,
	})
}

// placePhaseCalls gives the calls free positions after mainPosition and reserves
// them.
func (r *replyRun) placePhaseCalls(calls []phaseCall, mainPosition int64) error {
	planned := make([]int64, len(calls))
	for i, call := range calls {
		planned[i] = call.position
	}
	slots, err := r.m.chat.StageSlots(r.ctx, r.chatID, mainPosition, planned)
	if err != nil {
		return err
	}
	for i := range calls {
		calls[i].position = slots[i]
	}
	return r.reservePhaseSlots(calls)
}

func (r *replyRun) reservePhaseSlots(calls []phaseCall) error {
	partySlots := make([]party.StageSlot, 0, len(calls))
	universeSlots := make([]party.StageSlot, 0, len(calls))
	for _, call := range calls {
		slot := party.StageSlot{
			Stage:    call.stage,
			Position: call.position,
			MemberID: call.slotMemberID,
			Kind:     call.kind,
		}
		if call.kind == "party" {
			partySlots = append(partySlots, slot)
		} else {
			universeSlots = append(universeSlots, slot)
		}
	}
	if len(partySlots) > 0 {
		if _, err := party.ReserveStageSlots(r.ctx, r.m.chat, r.chatID, partySlots); err != nil {
			return err
		}
	}
	if len(universeSlots) > 0 {
		if _, err := party.ReserveStageSlots(r.ctx, r.m.chat, r.chatID, universeSlots); err != nil {
			for i := len(partySlots) - 1; i >= 0; i-- {
				if derr := r.m.chat.DropStage(r.settleCtx(), r.chatID, partySlots[i].Stage); derr != nil {
					r.recordAttempt(partySlots[i].Stage, derr)
				}
			}
			return err
		}
	}
	return nil
}

// discardReservedCalls is the idempotent cleanup fallback: unbound reserved
// stages are removed, bound stages (committed rows) are left untouched.
func (r *replyRun) discardReservedCalls(calls []phaseCall) {
	for i := len(calls) - 1; i >= 0; i-- {
		r.discardPlaceholder(calls[i].stage)
	}
}

// --- one phase call ---

func (r *replyRun) failPhase(stage string, err error) error {
	if r.ctx.Err() != nil || errors.Is(err, context.Canceled) {
		r.st.canceled = true
		r.discardPlaceholder(stage)
		r.j.emitStageTerminal(stage, "remove", "", "")
		return context.Canceled
	}
	code, msg := errorCodeMessage(err)
	r.discardPlaceholder(stage)
	r.j.emitStageTerminal(stage, "error", code, msg)
	r.recordAttempt(stage, err)
	return nil
}

// partyCallMain refers the call to the primary row plus any later rows it must
// also see; history is cut at the primary.
func partyCallMain(primaryRef string, laterRefs []string) scroll.Main {
	if strings.TrimSpace(primaryRef) == "" {
		return scroll.Main{Kind: scroll.MainContinue}
	}
	return scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: append([]string{primaryRef}, laterRefs...)}
}

// phaseRun is one phase call from prompt assembly to settlement.
type phaseRun struct {
	call           phaseCall
	err            error // assembly failure; the call never reaches the provider
	snap           scroll.Snapshot
	win            scroll.Window
	resolved       ResolvedConnection
	engine         *regex.Engine
	responseTarget string
	expand         func(string) string
	payload        scroll.Payload
	messages       []api.Message
	gate           *streamGate
	started        bool
	res            streamOutcome
	done           chan struct{}
}

// runPhaseBatch runs calls of one kind. Unless the party replies sequentially,
// calls stream concurrently when the connection limits allow more than one of
// them at a time, and none sees another's reply; otherwise they run in turn and
// each sees the replies before it.
// Settlement (commit, side effects, commands) always follows call order.
func (r *replyRun) runPhaseBatch(calls []phaseCall, primaryRef string) error {
	if calls[0].inTurn || !r.callsFitTogether(calls) {
		for _, call := range calls {
			run := r.preparePhaseCall(call, primaryRef)
			if release, ok := r.startPhaseCall(run); ok {
				r.streamPhaseCall(run)
				release()
			}
			if err := r.settlePhaseCall(run); err != nil {
				return err
			}
		}
		return nil
	}
	// Assemble every prompt before any reply commits or runs a command.
	runs := make([]*phaseRun, len(calls))
	for i, call := range calls {
		runs[i] = r.preparePhaseCall(call, primaryRef)
	}
	// Calls on one connection start in order; a full connection holds back only
	// its own.
	byConnection := map[string][]*phaseRun{}
	for _, run := range runs {
		bucket := connectionHint(run.resolved).ConnBucket
		byConnection[bucket] = append(byConnection[bucket], run)
	}
	for _, group := range byConnection {
		go func() {
			for _, run := range group {
				release, ok := r.startPhaseCall(run)
				if !ok {
					close(run.done)
					continue
				}
				go func() {
					defer close(run.done)
					defer release()
					r.streamPhaseCall(run)
				}()
			}
		}()
	}
	// Every run is settled even after a cancel, so each keeps its text.
	var firstErr error
	for _, run := range runs {
		<-run.done
		if err := r.settlePhaseCall(run); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// callsFitTogether reports whether the limits allow at least two of the calls
// at once. It asks about the limits, not the momentary load.
func (r *replyRun) callsFitTogether(calls []phaseCall) bool {
	if len(calls) < 2 {
		return false
	}
	hints := make([]AdmissionHint, 0, len(calls))
	for _, call := range calls {
		if resolved, err := r.m.resolveConnection(r.ctx, r.phaseConnectionQuery(call)); err == nil {
			hints = append(hints, connectionHint(resolved))
		}
	}
	return r.m.concurrentCalls(r.ctx, hints) > 1
}

func (r *replyRun) phaseConnectionQuery(call phaseCall) ConnectionQuery {
	query := ConnectionQuery{ChatID: r.chatID, CallKind: call.callKind}
	if (call.callKind == CallPartyMember || call.callKind == CallUniverseIndividual) && len(call.members) > 0 {
		mem := call.members[0]
		query.MemberOverrides = mem.Overrides
		key := party.OverrideResponseConnectionID
		if call.callKind == CallUniverseIndividual {
			key = party.OverrideGenerationConnectionID
		}
		memberConn := stringOverride(mem.Overrides, key)
		if memberConn == "" {
			memberConn = strings.TrimSpace(mem.ConnectionID)
		}
		query.MemberConnectionID = memberConn
	}
	return query
}

// preparePhaseCall resolves the connection and assembles the prompt.
func (r *replyRun) preparePhaseCall(call phaseCall, primaryRef string) *phaseRun {
	run := &phaseRun{call: call, done: make(chan struct{})}
	resolved, err := r.m.resolveConnection(r.ctx, r.phaseConnectionQuery(call))
	if err != nil {
		run.err = err
		return run
	}
	snap, err := r.m.promptSource.SnapshotWithout(r.ctx, r.chatID, r.laterRowIDs)
	if err != nil {
		run.err = err
		return run
	}
	profile := resolved.Profile
	if profile == "" {
		profile = fallbackPhaseProfile(call.callKind)
	}
	profile = profile.Normalized()
	partyText := partyTextForMembers(snap, call.members)
	snap.PartyText = partyText
	if call.kind == "party" {
		piggyback := profile == scroll.ProfilePartyPiggyback
		single := ""
		if chat.IsPartyChat(r.st.settings.Values) {
			silence := snap.PartyPrompts.ChatAnswer
			if r.st.mayPass {
				silence = snap.PartyPrompts.ChatPass
				if call.mayLeave && call.members[0].TriggerMode == party.TriggerModeSticky {
					silence = joinNonEmpty(" ", silence, snap.PartyPrompts.ChatLeave)
				}
			}
			single = joinNonEmpty("\n\n", snap.PartyPrompts.SingleChat, silence)
		} else if call.asked {
			single = snap.PartyPrompts.SingleAsked
		}
		if strings.TrimSpace(single) != "" {
			snap.PartyPrompts.Single = single
		}
		snap.PartyPrompts = DecoratePartyPrompts(snap, call.members, call.grouped, call.sticky, piggyback)
	} else {
		snap.PartyPrompts = DecorateUniversePrompts(snap, call.members)
		if chat.IsPartyChat(r.st.settings.Values) {
			snap.UniversePrompts = worldTurnPrompts(snap)
		}
	}
	engine := compileRules(snap)
	win := scroll.Window{
		ChatID:   r.chatID,
		ConnID:   resolved.ConnectionID,
		Surface:  scroll.SurfaceForProfile(profile),
		Grouping: resolved.Grouping,
		Profile:  profile,
		ScopeID:  call.scopeID,
		Main:     partyCallMain(primaryRef, slices.Concat(r.earlierRowIDs, r.partyRowIDs)),
	}
	payload, err := r.m.scroll.Pull(r.ctx, snapshotSource{snap: snap}, scroll.PullRequest{Window: win, Connection: resolved.Scroll})
	if err != nil {
		run.err = err
		return run
	}
	if r.rewriteRowID != "" {
		// The provider's chain holds the text that is being replaced.
		payload.PreviousResponseID = ""
	}
	rules := buildRenderRules(snap, engine, partyText, regex.TargetPartyGenerationRequest)
	run.snap, run.win, run.resolved, run.engine, run.payload = snap, win, resolved, engine, payload
	run.expand = commandMacroExpander(snap, partyText)
	run.responseTarget = phaseWrapperTarget(call.kind)
	run.messages = providerMessages(payload, rules)
	run.gate = newStreamGate(engine, r.m.actionTags, run.responseTarget, true, r.j, call.stage)
	return run
}

// startPhaseCall waits for capacity and announces the stage. ok is false when
// there is nothing to stream; a call canceled while waiting never starts.
func (r *replyRun) startPhaseCall(run *phaseRun) (release func(), ok bool) {
	if run.err == nil {
		var err error
		if release, err = r.m.acquireCallSlot(r.ctx, r.j, connectionHint(run.resolved)); err != nil {
			return nil, false
		}
	} else if r.ctx.Err() != nil {
		return nil, false
	}
	run.started = true
	r.j.emitStageStart(run.call.stage)
	return release, run.err == nil
}

func (r *replyRun) streamPhaseCall(run *phaseRun) {
	run.res = r.streamStageMessages(run.resolved, run.messages, run.payload, run.gate, nil,
		provider.CallTag{Purpose: run.call.kind, Stage: run.call.stage, Members: len(run.call.members)})
}

func (r *replyRun) settlePhaseCall(run *phaseRun) error {
	if !run.started {
		r.st.canceled = true
		r.discardPlaceholder(run.call.stage)
		return context.Canceled
	}
	if run.err != nil {
		return r.failPhase(run.call.stage, run.err)
	}
	return r.finishPhaseCall(run)
}

// phaseRowPlan is one committed row planned by a phase stage.
type phaseRowPlan struct {
	input    chat.StageCommitInput
	bodyText string
	out      commands.ResponseOutput
	memberID string
	reply    commands.ReplyContext
}

// phasePlanOut is one phase stage's parsed output. suppressed holds sections
// whose visible text is empty after the final transform: they commit no row and
// have no presence/last-spoke effects, but their commands still run once.
type phasePlanOut struct {
	rows           []phaseRowPlan
	suppressed     []phaseRowPlan
	offstage       []string
	gateFinal      string
	parseErr       error
	unmatched      bool
	unmatchedNames []string
}

// singleRowOutput plans one parsed section: a row when it has visible text,
// otherwise a suppressed section.
func singleRowOutput(row phaseRowPlan) phasePlanOut {
	if row.input.Text == "" {
		return phasePlanOut{suppressed: []phaseRowPlan{row}}
	}
	return phasePlanOut{rows: []phaseRowPlan{row}, gateFinal: row.input.Text}
}

func universeReplyContext(memberID string, targetMembers []string) commands.ReplyContext {
	return commands.ReplyContext{
		OwnerKind:     "universe",
		OwnerMember:   memberID,
		TargetKind:    "party",
		TargetMembers: targetMembers,
	}
}

func partyMemberReplyContext(memberID string) commands.ReplyContext {
	return commands.ReplyContext{OwnerKind: "party", OwnerMember: memberID, TargetKind: "user"}
}

func partyGenericReplyContext() commands.ReplyContext {
	return commands.ReplyContext{OwnerKind: "party", TargetKind: "user"}
}

func sectionMatchesMember(sectionName string, member party.Member, displayName string) bool {
	target := strings.TrimSpace(sectionName)
	if target == "" {
		return false
	}
	if strings.EqualFold(target, strings.TrimSpace(member.Name)) {
		return true
	}
	return displayName != "" && strings.EqualFold(target, strings.TrimSpace(displayName))
}

// groupedDisplayNames resolves each selected member's display name through the
// same roster projection/sheet fallback used for row authors so grouped
// sections match resolved display names (not only stored member names).
func groupedDisplayNames(snap scroll.Snapshot, members []party.Member) map[string]string {
	names := make(map[string]string, len(members))
	for _, member := range members {
		if name := memberDisplayName(snap, member); name != "" {
			names[member.ID] = name
		}
	}
	return names
}

func (r *replyRun) planPhaseOutput(call phaseCall, snap scroll.Snapshot, raw string, engine *regex.Engine, target string, expand func(string) string) phasePlanOut {
	if call.kind == "universe" {
		body := stripPartyWrapperTags(raw)
		if strings.TrimSpace(body) == "" {
			return phasePlanOut{}
		}
		out := r.finalTransform(body, engine, target, expand, false)
		visible := strings.TrimSpace(out.Text)
		memberID := ""
		if call.callKind == CallUniverseIndividual && len(call.members) > 0 {
			memberID = call.members[0].ID
		}
		row := phaseRowPlan{
			input: chat.StageCommitInput{
				Text: visible, Role: "assistant", Author: universeDisplayName(snap),
				MemberID: memberID, Origin: "universe",
				Meta: chat.RowMeta{Phase: "universe", JobID: r.j.jobID()},
			},
			bodyText: body, out: out, memberID: memberID,
			reply: universeReplyContext(memberID, memberIDs(call.members)),
		}
		return singleRowOutput(row)
	}
	if call.grouped {
		return r.planGroupedPartyOutput(call, snap, raw, engine, target, expand)
	}
	return r.planSinglePartyOutput(call, snap, raw, engine, target, expand)
}

func (r *replyRun) planSinglePartyOutput(call phaseCall, snap scroll.Snapshot, raw string, engine *regex.Engine, target string, expand func(string) string) phasePlanOut {
	if len(call.members) == 0 {
		return phasePlanOut{}
	}
	member := call.members[0]
	name := memberDisplayName(snap, member)
	sections, outside := parseTurnSections(raw)
	var body string
	switch {
	case len(sections) == 0:
		body = stripPartyWrapperTags(raw)
	case len(sections) >= 1:
		matched := make([]string, 0, len(sections))
		for _, sec := range sections {
			if sectionMatchesMember(sec.Name, member, name) {
				matched = append(matched, sec.Text)
			}
		}
		if len(matched) > 0 {
			body = joinNonEmpty("\n\n", matched...)
		} else if len(sections) == 1 {
			body = sections[0].Text
		} else {
			return phasePlanOut{parseErr: apperr.Validation("unmatched party output", "turn sections did not match member "+name)}
		}
		if outside != "" {
			body = joinNonEmpty("\n\n", body, outside)
		}
	}
	body = strings.TrimSpace(body)
	if body == "" {
		return phasePlanOut{}
	}
	// Judged without the blocks the rules take out, such as a COT.
	out := r.finalTransform(body, engine, target, expand, false)
	visible := strings.TrimSpace(out.Text)
	if party.IsOffstageOutput(visible) {
		if !call.mayLeave {
			return phasePlanOut{}
		}
		return phasePlanOut{offstage: []string{member.ID}}
	}
	author := name
	if author == "" {
		author = member.Name
	}
	row := phaseRowPlan{
		input: chat.StageCommitInput{
			Text: visible, Role: "assistant", Author: author, MemberID: member.ID,
			Origin: "party", Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID(), Asked: call.asked},
		},
		bodyText: body, out: out, memberID: member.ID,
		reply: partyMemberReplyContext(member.ID),
	}
	return singleRowOutput(row)
}

func (r *replyRun) planGroupedPartyOutput(call phaseCall, snap scroll.Snapshot, raw string, engine *regex.Engine, target string, expand func(string) string) phasePlanOut {
	sections, outside := parseTurnSections(raw)
	containsTurn := strings.Contains(strings.ToLower(raw), "<turn")
	if len(sections) == 0 {
		if strings.TrimSpace(raw) == "" {
			return phasePlanOut{}
		}
		body := raw
		if containsTurn {
			body = stripPartyWrapperTags(raw)
		}
		body = strings.TrimSpace(body)
		if body == "" {
			return phasePlanOut{}
		}
		return r.groupedUntaggedOutput(call, snap, body, engine, target, expand)
	}
	allSections := append([]party.GroupSection(nil), sections...)
	if outside != "" {
		allSections = append(allSections, party.GroupSection{Name: "", Text: outside})
	}
	allBlank := true
	for _, sec := range allSections {
		if strings.TrimSpace(sec.Text) != "" {
			allBlank = false
			break
		}
	}
	if allBlank {
		return phasePlanOut{}
	}
	matched, unmatched := party.MapGroupSectionsWithNames(call.members, groupedDisplayNames(snap, call.members), allSections)
	out := phasePlanOut{}
	visibleTexts := make([]string, 0, len(matched)+1)
	for _, ms := range matched {
		member := findMemberByID(call.members, ms.MemberID)
		if member.ID == "" {
			member.ID = ms.MemberID
		}
		body := strings.TrimSpace(ms.Text)
		if body == "" {
			continue
		}
		transformed := r.finalTransform(body, engine.For(member.CharacterID), target, expand, false)
		visible := strings.TrimSpace(transformed.Text)
		if party.IsOffstageOutput(visible) {
			out.offstage = append(out.offstage, member.ID)
			continue
		}
		author := memberDisplayName(snap, member)
		if author == "" {
			author = ms.Name
		}
		row := phaseRowPlan{
			input: chat.StageCommitInput{
				Text: visible, Role: "assistant", Author: author, MemberID: member.ID,
				Origin: "party", Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID()},
			},
			bodyText: body, out: transformed, memberID: member.ID,
			reply: partyMemberReplyContext(member.ID),
		}
		if visible == "" {
			out.suppressed = append(out.suppressed, row)
			continue
		}
		out.rows = append(out.rows, row)
		visibleTexts = append(visibleTexts, visible)
	}
	parts := make([]string, 0, len(unmatched))
	names := make([]string, 0, len(unmatched))
	for _, sec := range unmatched {
		text := strings.TrimSpace(sec.Text)
		if text == "" || party.IsOffstageOutput(text) {
			continue
		}
		parts = append(parts, text)
		if name := strings.TrimSpace(sec.Name); name != "" {
			names = append(names, name)
		}
	}
	if len(parts) > 0 {
		body := strings.Join(parts, "\n\n")
		transformed := r.finalTransform(body, engine.For(), target, expand, false)
		visible := strings.TrimSpace(transformed.Text)
		row := phaseRowPlan{
			input: chat.StageCommitInput{
				Text: visible, Role: "assistant", Author: "", MemberID: "",
				Origin: "party", Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID()},
			},
			bodyText: body, out: transformed, memberID: "",
			reply: partyGenericReplyContext(),
		}
		if visible == "" {
			out.suppressed = append(out.suppressed, row)
		} else {
			out.rows = append(out.rows, row)
			visibleTexts = append(visibleTexts, visible)
		}
		out.unmatched = true
		out.unmatchedNames = names
	}
	out.gateFinal = strings.Join(visibleTexts, "\n\n")
	return out
}

func (r *replyRun) groupedUntaggedOutput(call phaseCall, snap scroll.Snapshot, body string, engine *regex.Engine, target string, expand func(string) string) phasePlanOut {
	if len(call.members) == 1 {
		member := call.members[0]
		out := r.finalTransform(body, engine, target, expand, false)
		visible := strings.TrimSpace(out.Text)
		if party.IsOffstageOutput(visible) {
			return phasePlanOut{offstage: []string{member.ID}}
		}
		author := memberDisplayName(snap, member)
		if author == "" {
			author = member.Name
		}
		row := phaseRowPlan{
			input: chat.StageCommitInput{
				Text: visible, Role: "assistant", Author: author, MemberID: member.ID,
				Origin: "party", Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID()},
			},
			bodyText: body, out: out, memberID: member.ID,
			reply: partyMemberReplyContext(member.ID),
		}
		return singleRowOutput(row)
	}
	// Multiple selected members with untagged output: never fabricate a
	// speaker or drop silently; one generic party row plus attempt error.
	out := r.finalTransform(body, engine.For(), target, expand, false)
	planOut := singleRowOutput(phaseRowPlan{
		input: chat.StageCommitInput{
			Text: strings.TrimSpace(out.Text), Role: "assistant", Author: "", MemberID: "",
			Origin: "party", Meta: chat.RowMeta{Phase: "party", JobID: r.j.jobID()},
		},
		bodyText: body, out: out, memberID: "",
		reply: partyGenericReplyContext(),
	})
	planOut.unmatched = true
	return planOut
}

type committedPhaseRow struct {
	row  chat.Row
	plan phaseRowPlan
}

// commitPhaseRows settles planned rows in order. The first committed row uses
// the reserved stage slot; additional rows (grouped multiple members or the
// unmatched generic row) reserve temporary stages at consecutive free
// positions after the slot and drop those temporary reservations after
// settlement.
func (r *replyRun) commitPhaseRows(call phaseCall, plans []phaseRowPlan) ([]committedPhaseRow, error) {
	committed := make([]committedPhaseRow, 0, len(plans))
	var firstErr error
	for _, plan := range plans {
		stageName := call.stage
		tempName := ""
		if len(committed) > 0 {
			basePos := call.position + int64(len(committed))
			reserved := false
			for tries := 0; tries < 999; tries++ {
				name := fmt.Sprintf("%s#%d", call.stage, len(committed)+tries)
				if _, err := r.m.chat.ReserveStage(r.settleCtx(), r.chatID, name, basePos+int64(tries)); err != nil {
					if apperr.Is(err, apperr.CodeConflict) {
						continue
					}
					if firstErr == nil {
						firstErr = err
					}
					break
				}
				tempName = name
				reserved = true
				break
			}
			if !reserved {
				if firstErr != nil {
					r.recordAttempt(call.stage, firstErr)
				}
				continue
			}
			stageName = tempName
		}
		plan.input.PriorVariants, plan.input.PriorRowIDs, plan.input.PriorMarks = r.priorVariants, r.priorRowIDs, r.priorMarks
		plan.input.RewriteRowID = r.rewriteRowID
		row, _, err := r.m.chat.SettleStage(r.settleCtx(), r.chatID, stageName, plan.input)
		if tempName != "" {
			if derr := r.m.chat.DropStage(r.settleCtx(), r.chatID, tempName); derr != nil {
				r.recordAttempt(stageName, derr)
			}
		}
		if err != nil {
			r.recordAttempt(call.stage, err)
			if firstErr == nil {
				firstErr = err
			}
			if tempName == "" {
				break
			}
			continue
		}
		r.j.emitCommit(call.stage, []EventRow{RowToEventRow(row)})
		r.st.lastStageRowID = row.ID
		if call.kind == "party" {
			r.partyRowIDs = append(r.partyRowIDs, row.ID)
		}
		committed = append(committed, committedPhaseRow{row: row, plan: plan})
	}
	return committed, firstErr
}

func (r *replyRun) applyOffstage(stage string, ids []string) {
	if len(ids) == 0 || r.m.party == nil {
		return
	}
	ctx := r.settleCtx()
	p, err := r.m.party.Get(ctx, r.chatID)
	if err != nil {
		r.recordAttempt(stage, err)
		return
	}
	for _, id := range ids {
		if _, ok := party.ApplyOffstage(p, id); !ok {
			continue
		}
		if err := r.m.party.SetPresent(ctx, r.chatID, id, false); err != nil {
			r.recordAttempt(stage, err)
		}
	}
}

func (r *replyRun) applyPhaseSideEffects(call phaseCall, out phasePlanOut, committed []committedPhaseRow) {
	r.applyOffstage(call.stage, out.offstage)
	if call.kind != "party" || r.m.party == nil {
		return
	}
	ctx := r.settleCtx()
	committedIDs := make(map[string]bool, len(committed))
	for _, cr := range committed {
		if strings.TrimSpace(cr.plan.memberID) == "" || cr.plan.input.Origin != "party" {
			continue
		}
		committedIDs[cr.plan.memberID] = true
	}
	presence := party.Selection{PresenceChanges: map[string]bool{}}
	for id, entering := range call.presenceChanges {
		if entering && committedIDs[id] {
			presence.PresenceChanges[id] = true
		}
	}
	if len(presence.PresenceChanges) > 0 {
		if err := r.m.party.ApplyPresence(ctx, r.chatID, presence); err != nil {
			r.recordAttempt(call.stage, err)
		}
	}
}

func (r *replyRun) recordUnmatched(call phaseCall, out phasePlanOut) {
	names := make([]string, 0, len(out.unmatchedNames))
	for _, name := range out.unmatchedNames {
		if n := strings.TrimSpace(name); n != "" {
			names = append(names, n)
		}
	}
	msg := "party output contained unmatched sections"
	if len(names) > 0 {
		msg += ": " + strings.Join(names, ", ")
	}
	r.j.addAttemptError(call.stage, string(apperr.CodeValidation), msg)
}

// postPhaseCommands runs the commands of committed rows against their own row,
// then the commands of suppressed sections with an empty reply row id.
// postPhaseCommands runs what the replies of a call ask for; unfinished says the
// call was stopped or failed on the way.
func (r *replyRun) postPhaseCommands(call phaseCall, committed []committedPhaseRow, suppressed []phaseRowPlan, unfinished bool) {
	for _, cr := range committed {
		reply := cr.plan.reply
		reply.RowID = cr.row.ID
		r.postCommit(call.stage, cr.plan.bodyText, cr.plan.out, cr.plan.memberID, false, unfinished, reply)
	}
	for _, plan := range suppressed {
		reply := plan.reply
		reply.AnchorRowID = r.primaryRowID
		r.postCommit(call.stage, plan.bodyText, plan.out, plan.memberID, false, unfinished, reply)
	}
}

func (r *replyRun) finishPhaseCall(run *phaseRun) error {
	call, snap, win, resolved := run.call, run.snap, run.win, run.resolved
	engine, responseTarget, expand := run.engine, run.responseTarget, run.expand
	gate, res := run.gate, run.res
	stage := call.stage
	if res.canceled || res.err != nil || res.cutOff || r.ctx.Err() != nil {
		res.raw = r.cutInterrupted(engine, res.raw, responseTarget)
	}
	if res.canceled || r.ctx.Err() != nil {
		r.st.canceled = true
		var suppressed []phaseRowPlan
		if strings.TrimSpace(res.raw) != "" {
			out := r.planPhaseOutput(call, snap, res.raw, engine, responseTarget, expand)
			if out.parseErr == nil && len(out.rows) > 0 {
				gate.FinalSync(out.gateFinal)
				gate.Flush()
				rowsCommitted, firstErr := r.commitPhaseRows(call, out.rows)
				if len(rowsCommitted) > 0 {
					r.applyPhaseSideEffects(call, out, rowsCommitted)
					if out.unmatched {
						r.recordUnmatched(call, out)
					}
					if firstErr != nil {
						r.recordAttempt(stage, firstErr)
					}
					r.j.emitStageTerminal(stage, "done", "", "")
					if res.responseID != "" {
						r.recordResponse(win, snap, resolved.Scroll, res.responseID)
					}
					r.postPhaseCommands(call, rowsCommitted, out.suppressed, true)
					return context.Canceled
				}
				if firstErr != nil {
					r.recordAttempt(stage, firstErr)
				}
				gate.FinalSync("")
				gate.Flush()
				r.applyOffstage(stage, out.offstage)
				r.discardPlaceholder(stage)
				r.j.emitStageTerminal(stage, "remove", "", "")
				if res.responseID != "" {
					r.recordResponse(win, snap, resolved.Scroll, res.responseID)
				}
				return context.Canceled
			}
			gate.FinalSync("")
			gate.Flush()
			if out.parseErr == nil && len(out.offstage) > 0 {
				r.applyOffstage(stage, out.offstage)
			}
			if out.parseErr != nil {
				r.recordAttempt(stage, out.parseErr)
			}
			r.discardPlaceholder(stage)
			r.j.emitStageTerminal(stage, "remove", "", "")
			suppressed = out.suppressed
		} else {
			gate.FinalSync("")
			gate.Flush()
			r.discardPlaceholder(stage)
			r.j.emitStageTerminal(stage, "remove", "", "")
		}
		if res.responseID != "" {
			r.recordResponse(win, snap, resolved.Scroll, res.responseID)
		}
		r.postPhaseCommands(call, nil, suppressed, true)
		return context.Canceled
	}

	if res.err != nil {
		code, msg := errorCodeMessage(res.err)
		if strings.TrimSpace(res.raw) != "" {
			out := r.planPhaseOutput(call, snap, res.raw, engine, responseTarget, expand)
			if out.parseErr == nil && len(out.rows) > 0 {
				gate.FinalSync(out.gateFinal)
				gate.Flush()
				committed, firstErr := r.commitPhaseRows(call, out.rows)
				if len(committed) > 0 {
					r.applyPhaseSideEffects(call, out, committed)
					if out.unmatched {
						r.recordUnmatched(call, out)
					}
					if firstErr != nil {
						r.recordAttempt(stage, firstErr)
					}
					r.j.emitStageTerminal(stage, "done", "", "")
					if res.responseID != "" {
						r.recordResponse(win, snap, resolved.Scroll, res.responseID)
					}
					r.j.addAttemptError(stage, code, msg)
					r.postPhaseCommands(call, committed, out.suppressed, true)
					return nil
				}
			}
			gate.FinalSync("")
			gate.Flush()
			if out.parseErr == nil && len(out.offstage) > 0 {
				r.applyOffstage(stage, out.offstage)
			}
			r.discardPlaceholder(stage)
			r.j.emitStageTerminal(stage, "error", code, msg)
			r.recordAttempt(stage, res.err)
			if out.parseErr != nil {
				r.recordAttempt(stage, out.parseErr)
			}
			if res.responseID != "" {
				r.recordResponse(win, snap, resolved.Scroll, res.responseID)
			}
			if len(out.rows) == 0 {
				r.postPhaseCommands(call, nil, out.suppressed, true)
			}
			return nil
		}
		gate.FinalSync("")
		gate.Flush()
		r.discardPlaceholder(stage)
		r.j.emitStageTerminal(stage, "error", code, msg)
		r.recordAttempt(stage, res.err)
		if res.responseID != "" {
			r.recordResponse(win, snap, resolved.Scroll, res.responseID)
		}
		return nil
	}

	// Success.
	out := r.planPhaseOutput(call, snap, res.raw, engine, responseTarget, expand)
	if res.cutOff && len(out.rows) > 0 {
		out.rows[len(out.rows)-1].input.CutOff = true
	}
	if out.parseErr != nil {
		gate.FinalSync("")
		gate.Flush()
		r.discardPlaceholder(stage)
		pcode, pmsg := errorCodeMessage(out.parseErr)
		r.j.emitStageTerminal(stage, "error", pcode, pmsg)
		r.recordAttempt(stage, out.parseErr)
		if res.responseID != "" {
			r.recordResponse(win, snap, resolved.Scroll, res.responseID)
		}
		return nil
	}
	gate.FinalSync(out.gateFinal)
	gate.Flush()
	if len(out.rows) == 0 {
		r.discardPlaceholder(stage)
		r.applyOffstage(stage, out.offstage)
		if res.cutOff && len(out.offstage) == 0 {
			// Only hidden text, such as thinking, came before the limit.
			cutErr := emptyReplyError("length")
			code, msg := errorCodeMessage(cutErr)
			r.j.emitStageTerminal(stage, "error", code, msg)
			r.recordAttempt(stage, cutErr)
		} else {
			if call.asked {
				r.st.silent = append(r.st.silent, call.members[0].ID)
			}
			r.j.emitStageTerminal(stage, "remove", "", "")
		}
		if res.responseID != "" {
			r.recordResponse(win, snap, resolved.Scroll, res.responseID)
		}
		r.postPhaseCommands(call, nil, out.suppressed, false)
		return nil
	}
	committed, firstErr := r.commitPhaseRows(call, out.rows)
	if len(committed) == 0 {
		r.discardPlaceholder(stage)
		code, msg := string(apperr.CodeInternal), "party stage commit failed"
		if firstErr != nil {
			code, msg = errorCodeMessage(firstErr)
		}
		r.j.emitStageTerminal(stage, "error", code, msg)
		if firstErr != nil {
			r.recordAttempt(stage, firstErr)
		}
		if res.responseID != "" {
			r.recordResponse(win, snap, resolved.Scroll, res.responseID)
		}
		return nil
	}
	r.applyPhaseSideEffects(call, out, committed)
	if out.unmatched {
		r.recordUnmatched(call, out)
	}
	if firstErr != nil {
		r.recordAttempt(stage, firstErr)
	}
	r.j.emitStageTerminal(stage, "done", "", "")
	if res.responseID != "" {
		r.recordResponse(win, snap, resolved.Scroll, res.responseID)
	}
	r.postPhaseCommands(call, committed, out.suppressed, false)
	return nil
}
