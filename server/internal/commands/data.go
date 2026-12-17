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
// command. Identity is universe|party|<memberId> (user is rejected because
// user rows are not replies), or "self"/"@" resolved from the reply context:
// the reply's owner member/kind first, then its target member/kind.
func (r *Registry) handleLastReply(ctx context.Context, inv Invocation) (Result, error) {
	executor := r.dataExecutor()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/lastreply requires a data executor")
	}
	if len(inv.Args) < 2 {
		return Result{}, apperr.Validation("invalid /lastreply command",
			"usage: /lastreply <identity> <text>")
	}
	owner, err := resolveLastReplyOwner(inv.Args[0], inv.Meta.Reply)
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
		Entry:    owner,
		Selector: RowSelector{Owner: owner, NewestReply: true},
		Field:    "summary",
		HasField: true,
		Value:    value,
	}
	return executor.ExecuteData(ctx, cmd, inv)
}

// resolveLastReplyOwner resolves an explicit identity token or "self"/"@"
// from the reply context into the owner selector value.
func resolveLastReplyOwner(raw string, reply ReplyContext) (string, error) {
	identity := strings.TrimSpace(raw)
	if identity == "" {
		return "", apperr.Validation("invalid /lastreply identity", "identity is required")
	}
	lower := strings.ToLower(identity)
	if lower == "self" || identity == "@" {
		identity = replyOwnerIdentity(reply)
		if identity == "" {
			return "", apperr.Validation("invalid /lastreply identity",
				"cannot resolve self without reply context")
		}
		lower = strings.ToLower(identity)
	}
	switch lower {
	case "universe":
		return "universe", nil
	case "party":
		return "party", nil
	case "user":
		return "", apperr.Validation("invalid /lastreply identity", "/lastreply cannot target the user row")
	}
	if strings.ContainsAny(identity, " \t\r\n,") {
		return "", apperr.Validation("invalid /lastreply identity",
			fmt.Sprintf("identity %q is invalid", identity))
	}
	return identity, nil
}

// replyOwnerIdentity derives the current reply's identity from ReplyContext:
// the concrete owner member/kind first, then the target member/kind.
func replyOwnerIdentity(reply ReplyContext) string {
	if member := strings.TrimSpace(reply.OwnerMember); member != "" {
		return member
	}
	if kind := replyIdentityKind(reply.OwnerKind); kind != "" {
		return kind
	}
	if member := strings.TrimSpace(reply.TargetMember); member != "" {
		return member
	}
	return replyIdentityKind(reply.TargetKind)
}

func replyIdentityKind(kind string) string {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "universe":
		return "universe"
	case "user":
		return "user"
	case "party", "party_group":
		return "party"
	}
	return ""
}
