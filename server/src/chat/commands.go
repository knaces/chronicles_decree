// /db and /lastreply commands: one parser and executor shared by regex
// command rules, the model's <db> reply block, and the composer route.
//
// /db addresses committed rows. /lastreply addresses the current reply first
// (pending draft, then current-reply override, then newest committed), so the
// seeded <preplan> rule can write the reply summary through one generic
// command instead of a bespoke extractor.
package chat

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

const (
	commandFieldSummary    = "summary"
	maxCommandSummaryBytes = 2048
)

// commandSelector is one owner/target filter. kind is universe | user |
// party | member (a numeric party attachment id); party is the wildcard.
type commandSelector struct {
	kind   string
	member int64
}

// replyCommand is one parsed /db or /lastreply command.
type replyCommand struct {
	// action is get or set (an /lastreply command is always set).
	action    string
	lastReply bool

	scope   string
	turn    int64
	hasTurn bool
	owner   *commandSelector
	target  *commandSelector
	role    string
	origin  string
	images  string

	back    int
	hasBack bool

	field   string
	text    string
	hasText bool
}

// replyCommandResult is the composer/debug view of one executed command.
type replyCommandResult struct {
	Action   string `json:"action"`
	TurnID   int64  `json:"turn_id,omitempty"`
	DraftKey string `json:"draft_key,omitempty"`
	Field    string `json:"field"`
	Value    string `json:"value,omitempty"`
}

// executeReplyCommand parses and runs one command. Commands are best-effort
// side effects; callers may log the error but never fail a reply for it.
func (m *Manager) executeReplyCommand(ctx context.Context, chatID int64, raw string, replyCtx action.ReplyContext) (replyCommandResult, error) {
	cmd, err := parseReplyCommand(raw)
	if err != nil {
		return replyCommandResult{}, err
	}
	if cmd.lastReply {
		return m.executeLastReply(ctx, chatID, cmd, replyCtx)
	}
	return m.executeDBCommand(ctx, chatID, cmd)
}

// parseReplyCommand parses the key=value grammar. text= must be last and
// consumes the remainder verbatim; every earlier value is one token.
func parseReplyCommand(raw string) (replyCommand, error) {
	cmd := replyCommand{field: commandFieldSummary}
	text := strings.TrimSpace(raw)
	if text == "" {
		return cmd, fmt.Errorf("%w: empty command", apperr.ErrValidation)
	}
	text = strings.TrimPrefix(text, "/")
	head, rest := splitCommand(text)
	switch strings.ToLower(head) {
	case "db":
		action, tail := splitCommand(rest)
		switch strings.ToLower(action) {
		case "get", "set":
			cmd.action = strings.ToLower(action)
		default:
			return cmd, fmt.Errorf("%w: /db needs get or set", apperr.ErrValidation)
		}
		rest = tail
	case "lastreply":
		cmd.action = "set"
		cmd.lastReply = true
	default:
		return cmd, fmt.Errorf("%w: unknown command %q", apperr.ErrValidation, head)
	}

	seen := map[string]bool{}
	for {
		rest = strings.TrimLeft(rest, " \t\r\n")
		if rest == "" {
			break
		}
		eq := strings.IndexByte(rest, '=')
		if eq < 0 {
			return cmd, fmt.Errorf("%w: expected key=value in %q", apperr.ErrValidation, raw)
		}
		key := strings.ToLower(strings.TrimSpace(rest[:eq]))
		if key == "" || strings.ContainsAny(key, " \t\r\n") {
			return cmd, fmt.Errorf("%w: bad command key in %q", apperr.ErrValidation, raw)
		}
		if seen[key] {
			return cmd, fmt.Errorf("%w: duplicate command key %q", apperr.ErrValidation, key)
		}
		seen[key] = true
		valueText := rest[eq+1:]
		if key == "text" {
			// text= consumes everything that follows; trim one leading space
			// (and any further outer whitespace) without escaping the rest.
			if strings.HasPrefix(valueText, " ") {
				valueText = valueText[1:]
			} else if strings.HasPrefix(valueText, "\t") {
				valueText = valueText[1:]
			}
			cmd.text = strings.TrimSpace(valueText)
			cmd.hasText = true
			rest = ""
			break
		}
		value := valueText
		if idx := strings.IndexAny(valueText, " \t\r\n"); idx >= 0 {
			value = valueText[:idx]
			rest = valueText[idx:]
		} else {
			rest = ""
		}
		if err := cmd.setKey(key, strings.TrimSpace(value)); err != nil {
			return cmd, err
		}
	}
	if err := cmd.validate(); err != nil {
		return cmd, err
	}
	cmd.text = normalizeCommandSummary(cmd.text)
	return cmd, nil
}

// setKey assigns one parsed key=value token.
func (cmd *replyCommand) setKey(key, value string) error {
	switch key {
	case "scope":
		cmd.scope = strings.ToLower(value)
	case "turn":
		id, err := strconv.ParseInt(value, 10, 64)
		if err != nil || id <= 0 {
			return fmt.Errorf("%w: turn must be a positive id", apperr.ErrValidation)
		}
		cmd.turn, cmd.hasTurn = id, true
	case "owner":
		sel, err := parseCommandSelector(value)
		if err != nil {
			return err
		}
		cmd.owner = sel
	case "target":
		sel, err := parseCommandSelector(value)
		if err != nil {
			return err
		}
		cmd.target = sel
	case "role":
		role := strings.ToLower(value)
		switch role {
		case "user", "assistant", "system":
			cmd.role = role
		default:
			return fmt.Errorf("%w: role must be user, assistant, or system", apperr.ErrValidation)
		}
	case "origin":
		origin := strings.ToLower(value)
		switch origin {
		case "normal", "party", "universe":
			cmd.origin = origin
		default:
			return fmt.Errorf("%w: origin must be normal, party, or universe", apperr.ErrValidation)
		}
	case "images":
		images := strings.ToLower(value)
		switch images {
		case "exclude", "include":
			cmd.images = images
		default:
			return fmt.Errorf("%w: images must be exclude or include", apperr.ErrValidation)
		}
	case "back":
		n, err := strconv.Atoi(value)
		if err != nil || n < 0 {
			return fmt.Errorf("%w: back must be >= 0", apperr.ErrValidation)
		}
		cmd.back, cmd.hasBack = n, true
	case "field":
		field := strings.ToLower(value)
		if field != commandFieldSummary {
			return fmt.Errorf("%w: unsupported field %q", apperr.ErrValidation, field)
		}
		cmd.field = field
	case "text":
		// text= never reaches setKey; kept for exhaustiveness.
	default:
		return fmt.Errorf("%w: unknown command key %q", apperr.ErrValidation, key)
	}
	return nil
}

// validate enforces the action-specific grammar.
func (cmd replyCommand) validate() error {
	if cmd.scope != "" && !strings.EqualFold(cmd.scope, "chathistory") {
		return fmt.Errorf("%w: unsupported scope %q", apperr.ErrValidation, cmd.scope)
	}
	if cmd.lastReply {
		if cmd.scope != "" || cmd.hasTurn || cmd.hasBack || cmd.role != "" || cmd.origin != "" || cmd.images != "" {
			return fmt.Errorf("%w: /lastreply does not take scope/turn/back/role/origin/images", apperr.ErrValidation)
		}
		if cmd.owner != nil && cmd.owner.kind == "user" {
			return fmt.Errorf("%w: /lastreply cannot target the user row", apperr.ErrValidation)
		}
	}
	switch cmd.action {
	case "get":
		if cmd.hasText {
			return fmt.Errorf("%w: get does not take text", apperr.ErrValidation)
		}
	case "set":
		if !cmd.hasText {
			return fmt.Errorf("%w: set needs text=<value>", apperr.ErrValidation)
		}
		if strings.TrimSpace(cmd.text) == "" {
			return fmt.Errorf("%w: summary text cannot be empty", apperr.ErrValidation)
		}
		if len(normalizeCommandSummary(cmd.text)) > maxCommandSummaryBytes {
			return fmt.Errorf("%w: summary text is too long", apperr.ErrValidation)
		}
		if !cmd.lastReply && !cmd.hasTurn && !cmd.hasBack {
			return fmt.Errorf("%w: /db set needs turn=<id> or an explicit back=<n>", apperr.ErrValidation)
		}
	default:
		return fmt.Errorf("%w: missing command action", apperr.ErrValidation)
	}
	return nil
}

// normalizeCommandSummary collapses whitespace runs to single spaces.
func normalizeCommandSummary(text string) string {
	return strings.Join(strings.Fields(text), " ")
}

// parseCommandSelector parses universe | user | party | <party id>.
func parseCommandSelector(raw string) (*commandSelector, error) {
	value := strings.ToLower(strings.TrimSpace(raw))
	switch value {
	case "universe":
		return &commandSelector{kind: "universe"}, nil
	case "user":
		return &commandSelector{kind: "user"}, nil
	case "party":
		return &commandSelector{kind: "party"}, nil
	}
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id < 0 {
		return nil, fmt.Errorf("%w: bad owner/target %q", apperr.ErrValidation, raw)
	}
	if id == 0 {
		return &commandSelector{kind: "user"}, nil
	}
	return &commandSelector{kind: "member", member: id}, nil
}

// turnIdentity is the owner/target view of one committed turn or draft.
type turnIdentity struct {
	ownerKind     string
	ownerMember   int64
	targetKind    string
	targetMember  int64
	targetMembers []int64
}

// identityOfTurn maps a stored row to its owner/target, falling back to the
// legacy role/member/origin conventions when metadata is absent.
func identityOfTurn(t storage.ChatTurn) turnIdentity {
	id := turnIdentity{
		ownerKind: t.Meta.OwnerKind, ownerMember: t.Meta.OwnerMember,
		targetKind: t.Meta.TargetKind, targetMember: t.Meta.TargetMember,
		targetMembers: t.Meta.TargetMembers,
	}
	if id.ownerKind == "" {
		switch {
		case t.Role == "user":
			id.ownerKind = "user"
		case t.Member != nil && *t.Member > 0:
			id.ownerKind, id.ownerMember = "party", *t.Member
		case t.Role == "assistant":
			id.ownerKind = "universe"
		}
	}
	if id.ownerKind == "party" && id.ownerMember == 0 && t.Member != nil && *t.Member > 0 {
		id.ownerMember = *t.Member
	}
	if id.targetKind == "" {
		switch id.ownerKind {
		case "user":
			id.targetKind = "universe"
		case "party":
			id.targetKind = "universe"
		case "universe":
			id.targetKind = "user"
		}
	}
	return id
}

// identityOfContext maps the reply being generated to its owner/target.
func identityOfContext(c action.ReplyContext) turnIdentity {
	return turnIdentity{
		ownerKind: c.OwnerKind, ownerMember: c.OwnerMember,
		targetKind: c.TargetKind, targetMember: c.TargetMember,
		targetMembers: c.TargetMembers,
	}
}

// identityOfDraft maps a pending draft to its owner/target.
func identityOfDraft(d *draftState) turnIdentity {
	return turnIdentity{
		ownerKind: d.ownerKind, ownerMember: d.ownerMember,
		targetKind: d.targetKind, targetMember: d.targetMember,
		targetMembers: d.targetMembers,
	}
}

// matchesOwner reports a selector hit; party is the wildcard for any member.
func matchesOwner(sel *commandSelector, id turnIdentity) bool {
	if sel == nil {
		return true
	}
	switch sel.kind {
	case "universe":
		return id.ownerKind == "universe"
	case "user":
		return id.ownerKind == "user"
	case "party":
		return id.ownerKind == "party"
	case "member":
		return id.ownerKind == "party" && id.ownerMember == sel.member
	}
	return false
}

// matchesTarget reports a selector hit; target=party also matches a group.
func matchesTarget(sel *commandSelector, id turnIdentity) bool {
	if sel == nil {
		return true
	}
	switch sel.kind {
	case "universe":
		return id.targetKind == "universe"
	case "user":
		return id.targetKind == "user"
	case "party":
		return id.targetKind == "party" || id.targetKind == "party_group"
	case "member":
		if id.targetKind == "party" && id.targetMember == sel.member {
			return true
		}
		return containsInt64(id.targetMembers, sel.member)
	}
	return false
}

// matchesIdentity applies both selector filters to one row/draft/context.
func matchesIdentity(owner, target *commandSelector, id turnIdentity) bool {
	return matchesOwner(owner, id) && matchesTarget(target, id)
}

// sameIdentity reports whether two owner/target views describe one reply.
func sameIdentity(a, b turnIdentity) bool {
	if a.ownerKind != b.ownerKind || a.ownerMember != b.ownerMember ||
		a.targetKind != b.targetKind || a.targetMember != b.targetMember ||
		len(a.targetMembers) != len(b.targetMembers) {
		return false
	}
	for i := range a.targetMembers {
		if a.targetMembers[i] != b.targetMembers[i] {
			return false
		}
	}
	return true
}

// executeDBCommand runs one /db get or set.
func (m *Manager) executeDBCommand(ctx context.Context, chatID int64, cmd replyCommand) (replyCommandResult, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return replyCommandResult{}, err
	}
	matched := filterCommandTurns(turns, cmd)
	// Position is the only ordering: newest first, id as the stable tiebreak.
	sort.SliceStable(matched, func(i, j int) bool {
		if matched[i].Position != matched[j].Position {
			return matched[i].Position > matched[j].Position
		}
		return matched[i].ID > matched[j].ID
	})
	turn, err := pickCommandTurn(matched, cmd)
	if err != nil {
		return replyCommandResult{}, err
	}
	switch cmd.action {
	case "get":
		return replyCommandResult{
			Action: "get", TurnID: turn.ID, Field: cmd.field,
			Value: commandFieldValue(turn, cmd.field),
		}, nil
	case "set":
		if err := m.SetTurnSummary(ctx, chatID, turn.ID, cmd.text); err != nil {
			return replyCommandResult{}, err
		}
		return replyCommandResult{Action: "set", TurnID: turn.ID, Field: cmd.field, Value: cmd.text}, nil
	}
	return replyCommandResult{}, fmt.Errorf("%w: unknown command action", apperr.ErrValidation)
}

// filterCommandTurns applies role/origin/owner/target filters.
func filterCommandTurns(turns []storage.ChatTurn, cmd replyCommand) []storage.ChatTurn {
	out := make([]storage.ChatTurn, 0, len(turns))
	for _, turn := range turns {
		if cmd.role != "" && turn.Role != cmd.role {
			continue
		}
		if cmd.origin != "" {
			origin := turn.Origin
			if cmd.origin == "normal" {
				if origin != "" {
					continue
				}
			} else if origin != cmd.origin {
				continue
			}
		}
		if !matchesIdentity(cmd.owner, cmd.target, identityOfTurn(turn)) {
			continue
		}
		out = append(out, turn)
	}
	return out
}

// pickCommandTurn resolves a turn id or the position-ordered back ordinal.
func pickCommandTurn(matched []storage.ChatTurn, cmd replyCommand) (storage.ChatTurn, error) {
	if cmd.hasTurn {
		for _, turn := range matched {
			if turn.ID == cmd.turn {
				return turn, nil
			}
		}
		return storage.ChatTurn{}, fmt.Errorf("%w: turn %d does not match the command filters", apperr.ErrValidation, cmd.turn)
	}
	back := cmd.back // get defaults to 0 (newest); set requires explicit back
	if back < 0 || back >= len(matched) {
		return storage.ChatTurn{}, fmt.Errorf("%w: no committed turn matched; widen the filters or use turn=<id>",
			apperr.ErrValidation)
	}
	return matched[back], nil
}

// commandFieldValue reads one registry field from a turn.
func commandFieldValue(turn storage.ChatTurn, field string) string {
	switch field {
	case commandFieldSummary:
		if turn.Summary != nil {
			return *turn.Summary
		}
	}
	return ""
}

// executeLastReply writes the pending draft, the current reply, or the newest
// committed reply for one owner/target pair.
func (m *Manager) executeLastReply(ctx context.Context, chatID int64, cmd replyCommand, replyCtx action.ReplyContext) (replyCommandResult, error) {
	ctxID := identityOfContext(replyCtx)
	owner := cmd.owner
	if owner == nil {
		owner = contextSelector(ctxID.ownerKind, ctxID.ownerMember, "owner")
	}
	target := cmd.target
	if target == nil {
		if cmd.owner != nil && cmd.owner.kind == "universe" {
			// An explicit universe owner is ambiguous when a reaction is also
			// pending: default to the main reply. Use target=party (or a
			// numeric target) to select the reaction.
			target = &commandSelector{kind: "user"}
		} else {
			target = contextSelector(ctxID.targetKind, ctxID.targetMember, "target")
		}
	}
	if owner == nil {
		return replyCommandResult{}, fmt.Errorf("%w: /lastreply needs an owner", apperr.ErrValidation)
	}
	if owner.kind == "user" {
		return replyCommandResult{}, fmt.Errorf("%w: /lastreply cannot target the user row", apperr.ErrValidation)
	}
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return replyCommandResult{}, err
	}
	m.draftMu.Lock()
	candidates := make([]*draftState, 0)
	for _, d := range m.drafts[chatID] {
		if d.groupID != replyCtx.GroupID {
			continue
		}
		if !matchesIdentity(owner, target, identityOfDraft(d)) {
			continue
		}
		candidates = append(candidates, d)
	}
	m.draftMu.Unlock()
	if len(candidates) > 0 {
		if owner.kind == "party" {
			members := map[int64]bool{}
			for _, d := range candidates {
				members[d.ownerMember] = true
			}
			if len(members) > 1 {
				return replyCommandResult{}, fmt.Errorf("%w: several pending party members match; use a numeric owner", apperr.ErrValidation)
			}
		}
		sort.SliceStable(candidates, func(i, j int) bool {
			ci := sameIdentity(identityOfDraft(candidates[i]), ctxID)
			cj := sameIdentity(identityOfDraft(candidates[j]), ctxID)
			if ci != cj {
				return ci
			}
			if candidates[i].position != candidates[j].position {
				return candidates[i].position > candidates[j].position
			}
			return candidates[i].key > candidates[j].key
		})
		chosen := candidates[0]
		if err := m.SetDraftSummary(ctx, chatID, chosen.key, cmd.text); err != nil {
			return replyCommandResult{}, err
		}
		return replyCommandResult{Action: "set", DraftKey: chosen.key, Field: cmd.field, Value: cmd.text}, nil
	}
	// No draft yet: when the selectors describe the reply being generated,
	// hold the summary for the draft that is about to be created. A group
	// that no longer exists means the reply is already committed (or gone),
	// so fall through to the committed lookup instead.
	if matchesIdentity(owner, target, ctxID) {
		if _, err := m.store.GetTurnGroup(ctx, chatID, replyCtx.GroupID); err == nil {
			m.pendingCommandSummary(chatID, replyCtx.GroupID, ctxID, cmd.text)
			return replyCommandResult{Action: "set", Field: cmd.field, Value: cmd.text}, nil
		}
	}
	// Committed fallback: the newest matching row by position.
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return replyCommandResult{}, err
	}
	matched := filterCommandTurns(turns, replyCommand{role: cmd.role, origin: cmd.origin, owner: owner, target: target})
	sort.SliceStable(matched, func(i, j int) bool {
		if matched[i].Position != matched[j].Position {
			return matched[i].Position > matched[j].Position
		}
		return matched[i].ID > matched[j].ID
	})
	if len(matched) == 0 {
		return replyCommandResult{}, fmt.Errorf("%w: no reply matched %s; widen the filters or use /db turn=<id>",
			apperr.ErrValidation, describeSelectors(owner, target))
	}
	turn := matched[0]
	if err := m.SetTurnSummary(ctx, chatID, turn.ID, cmd.text); err != nil {
		return replyCommandResult{}, err
	}
	return replyCommandResult{Action: "set", TurnID: turn.ID, Field: cmd.field, Value: cmd.text}, nil
}

// contextSelector converts reply context to a selector. An empty kind with
// member 0 is the user row.
func contextSelector(kind string, member int64, side string) *commandSelector {
	switch kind {
	case "universe":
		return &commandSelector{kind: "universe"}
	case "user":
		return &commandSelector{kind: "user"}
	case "party":
		if member > 0 {
			return &commandSelector{kind: "member", member: member}
		}
		return &commandSelector{kind: "party"}
	case "party_group":
		if side == "target" {
			return &commandSelector{kind: "party"}
		}
	}
	if member > 0 {
		return &commandSelector{kind: "member", member: member}
	}
	return nil
}

// describeSelectors renders a filter description for a no-match error.
func describeSelectors(owner, target *commandSelector) string {
	parts := make([]string, 0, 2)
	if owner != nil {
		parts = append(parts, "owner="+selectorLabel(owner))
	}
	if target != nil {
		parts = append(parts, "target="+selectorLabel(target))
	}
	if len(parts) == 0 {
		return "the reply"
	}
	return strings.Join(parts, " ")
}

func selectorLabel(sel *commandSelector) string {
	if sel.kind == "member" {
		return strconv.FormatInt(sel.member, 10)
	}
	return sel.kind
}

// RunCommand executes one composer /db command against committed rows.
// /lastreply stays model/rule-only.
func (m *Manager) RunCommand(ctx context.Context, chatID int64, command string) (replyCommandResult, error) {
	cmd, err := parseReplyCommand(command)
	if err != nil {
		return replyCommandResult{}, err
	}
	if cmd.lastReply {
		return replyCommandResult{}, fmt.Errorf("%w: /lastreply is model/rule-only", apperr.ErrValidation)
	}
	return m.executeDBCommand(ctx, chatID, cmd)
}

// SetTurnSummary writes one committed turn's summary. Summary writes are
// treated as edits for Scroll and never touch the reply text or compression.
func (m *Manager) SetTurnSummary(ctx context.Context, chatID, turnID int64, summary string) error {
	summary = normalizeCommandSummary(summary)
	if summary == "" {
		return fmt.Errorf("%w: summary text cannot be empty", apperr.ErrValidation)
	}
	if len(summary) > maxCommandSummaryBytes {
		return fmt.Errorf("%w: summary text is too long", apperr.ErrValidation)
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.store.SetChatTurnSummary(ctx, chatID, turnID, summary); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeEdited})
	return nil
}

// SetDraftSummary writes one pending draft's selected-variant summary. A
// pending placeholder has no variant yet, so the value is held until its real
// variant lands. Draft writes never commit the group or rebuild Scroll.
func (m *Manager) SetDraftSummary(ctx context.Context, chatID int64, key, summary string) error {
	summary = normalizeCommandSummary(summary)
	if summary == "" {
		return fmt.Errorf("%w: summary text cannot be empty", apperr.ErrValidation)
	}
	if len(summary) > maxCommandSummaryBytes {
		return fmt.Errorf("%w: summary text is too long", apperr.ErrValidation)
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	d := m.drafts[chatID][key]
	if d == nil {
		m.draftMu.Unlock()
		return fmt.Errorf("%w: draft %s not found", apperr.ErrValidation, key)
	}
	if len(d.variants) == 0 {
		id, groupID := identityOfDraft(d), d.groupID
		m.draftMu.Unlock()
		m.pendingCommandSummary(chatID, groupID, id, summary)
		return nil
	}
	d.variants[d.index].Summary = summary
	m.draftMu.Unlock()
	return m.persistDraft(ctx, chatID, key)
}

// pendingCommandSummaryKey identifies the reply a held summary belongs to.
// It is group-scoped so an unconsumed hold can never leak into a later group.
func pendingCommandSummaryKey(chatID int64, groupID string, id turnIdentity) string {
	members := make([]string, 0, len(id.targetMembers))
	for _, member := range id.targetMembers {
		members = append(members, strconv.FormatInt(member, 10))
	}
	return fmt.Sprintf("%d|%s|%s|%d|%s|%d|%s",
		chatID, groupID, id.ownerKind, id.ownerMember,
		id.targetKind, id.targetMember, strings.Join(members, ","))
}

// pendingCommandSummary holds a summary for a reply whose draft does not exist
// yet (a reserved placeholder or an imminent create).
func (m *Manager) pendingCommandSummary(chatID int64, groupID string, id turnIdentity, summary string) {
	m.cmdMu.Lock()
	if m.commandSummaries == nil {
		m.commandSummaries = map[string]string{}
	}
	m.commandSummaries[pendingCommandSummaryKey(chatID, groupID, id)] = summary
	m.cmdMu.Unlock()
}

// takeCommandSummary consumes a held summary for a new draft variant.
func (m *Manager) takeCommandSummary(chatID int64, groupID string, id turnIdentity) (string, bool) {
	key := pendingCommandSummaryKey(chatID, groupID, id)
	m.cmdMu.Lock()
	summary, ok := m.commandSummaries[key]
	if ok {
		delete(m.commandSummaries, key)
	}
	m.cmdMu.Unlock()
	return summary, ok
}
