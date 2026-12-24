package commands

import (
	"context"
	"fmt"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// handleTurnTextField builds the handlers for /compress and /summary: both
// sit over the same generic chat-row data command and address one turn by id.
func (r *Registry) handleTurnTextField(field string) func(context.Context, Invocation) (Result, error) {
	return func(ctx context.Context, inv Invocation) (Result, error) {
		executor := r.dataExecutor()
		if executor == nil {
			return Result{}, apperr.NotConfigured("/" + inv.Name + " requires a data executor")
		}
		cmd, err := parseTurnTextCommand(inv.Args, field)
		if err != nil {
			return Result{}, err
		}
		return executor.ExecuteData(ctx, cmd, inv)
	}
}

// parseTurnTextCommand parses "<turnID> <text>" for a chat-row text field.
func parseTurnTextCommand(args []string, field string) (DataCommand, error) {
	if len(args) < 2 {
		return DataCommand{}, apperr.Validation("missing command argument",
			"usage: <turnID> <text>")
	}
	turnID := strings.TrimSpace(args[0])
	if turnID == "" {
		return DataCommand{}, apperr.Validation("invalid command argument", "turn id is required")
	}
	if strings.ContainsAny(turnID, " \t\r\n,") {
		return DataCommand{}, apperr.Validation("invalid command argument",
			fmt.Sprintf("turn id %q is invalid", turnID))
	}
	value, err := NormalizeCommandText(strings.Join(args[1:], " "))
	if err != nil {
		return DataCommand{}, err
	}
	if value == "" {
		return DataCommand{}, apperr.Validation("invalid command argument", "text cannot be empty")
	}
	return DataCommand{
		Scope:    ScopeChat,
		Target:   "turn",
		Entry:    turnID,
		Selector: RowSelector{TurnID: turnID},
		Field:    field,
		HasField: true,
		Value:    value,
	}, nil
}

// handleLastReply is the context-aware alias over the generic chat-row
// command. An explicit identity (universe|party|<memberId>; user is rejected
// because user rows are not replies) selects that identity's newest committed
// reply. "self"/"@" selects exactly the row this reply committed, so a
// suppressed reply (no row) is a validation error instead of a write to an
// older reply.
func (r *Registry) handleLastReply(ctx context.Context, inv Invocation) (Result, error) {
	executor := r.dataExecutor()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/lastreply requires a data executor")
	}
	if len(inv.Args) < 2 {
		return Result{}, apperr.Validation("invalid /lastreply command",
			"usage: /lastreply <identity> <text>")
	}
	entry, selector, err := resolveLastReplySelector(inv.Args[0], inv.Meta.Reply)
	if err != nil {
		return Result{}, err
	}
	value, err := NormalizeCommandText(strings.Join(inv.Args[1:], " "))
	if err != nil {
		return Result{}, err
	}
	if value == "" {
		return Result{}, apperr.Validation("invalid /lastreply command", "summary text cannot be empty")
	}
	cmd := DataCommand{
		Scope:    ScopeChat,
		Target:   "turn",
		Entry:    entry,
		Selector: selector,
		Field:    "summary",
		HasField: true,
		Value:    value,
	}
	return executor.ExecuteData(ctx, cmd, inv)
}

// resolveLastReplySelector resolves an identity token into the selector entry
// and row selector: "self"/"@" address the reply's own committed row, any other
// identity its newest committed reply.
func resolveLastReplySelector(raw string, reply ReplyContext) (string, RowSelector, error) {
	identity := strings.TrimSpace(raw)
	if identity == "" {
		return "", RowSelector{}, apperr.Validation("invalid /lastreply identity", "identity is required")
	}
	lower := strings.ToLower(identity)
	if lower == "self" || identity == "@" {
		rowID := strings.TrimSpace(reply.RowID)
		if rowID == "" {
			return "", RowSelector{}, apperr.Validation("invalid /lastreply identity",
				"cannot resolve self: this reply committed no row")
		}
		return rowID, RowSelector{TurnID: rowID}, nil
	}
	switch lower {
	case "universe", "party":
		identity = lower
	case "user":
		return "", RowSelector{}, apperr.Validation("invalid /lastreply identity", "/lastreply cannot target the user row")
	}
	if strings.ContainsAny(identity, " \t\r\n,") {
		return "", RowSelector{}, apperr.Validation("invalid /lastreply identity",
			fmt.Sprintf("identity %q is invalid", identity))
	}
	return identity, RowSelector{Owner: identity, NewestReply: true}, nil
}

// requireReplyRowForRelativeSelector rejects generated /db row selectors that
// resolve relative to the newest rows when the reply committed no row: they
// would address an older reply. Exact turn ids and selectors limited to user
// rows stay valid.
func requireReplyRowForRelativeSelector(cmd DataCommand, meta RequestMeta) error {
	sel := cmd.Selector
	if meta.Context != ContextGenerated || cmd.Target != "turn" || strings.TrimSpace(meta.Reply.RowID) != "" {
		return nil
	}
	if sel.TurnID != "" || ((sel.Role == "user" || sel.Owner == "user") && !sel.NewestReply) {
		return nil
	}
	return apperr.Validation("invalid row selector",
		"this reply committed no row; use an exact turn id")
}
