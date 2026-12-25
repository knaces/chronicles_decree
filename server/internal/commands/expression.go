package commands

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

// ExpressionCommand is one parsed /expression command. RowID is empty for the
// newest reply; Name "none" clears.
type ExpressionCommand struct {
	RowID string
	Name  string
}

// ExpressionExecutor stores the feeling a reply shows.
type ExpressionExecutor interface {
	ExecuteExpression(ctx context.Context, cmd ExpressionCommand, inv Invocation) (Result, error)
}

// handleExpression parses "[turn=<id>] <name>". A command from a reply without
// a target sets that reply, and fails when it committed no row.
func (r *Registry) handleExpression(ctx context.Context, inv Invocation) (Result, error) {
	r.mu.RLock()
	executor := r.expressions
	r.mu.RUnlock()
	if executor == nil {
		return Result{}, apperr.NotConfigured("/expression is not available")
	}
	args, cmd := inv.Args, ExpressionCommand{}
	if len(args) > 0 {
		if id, ok := strings.CutPrefix(args[0], "turn="); ok && id != "" {
			cmd.RowID, args = id, args[1:]
		}
	}
	if len(args) == 0 {
		return Result{}, apperr.Validation("invalid /expression command", "usage: /expression [turn=<id>] <name>|none")
	}
	name, err := NormalizeCommandText(strings.Join(args, " "))
	if err != nil {
		return Result{}, err
	}
	cmd.Name = strings.ToLower(name)
	if cmd.RowID == "" && inv.Meta.Context != ContextComposer {
		if cmd.RowID = inv.Meta.Reply.RowID; cmd.RowID == "" {
			return Result{}, apperr.Validation("invalid /expression command", "this reply committed no row")
		}
	}
	return executor.ExecuteExpression(ctx, cmd, inv)
}

// SetExpressionExecutor wires /expression.
func (r *Registry) SetExpressionExecutor(executor ExpressionExecutor) {
	r.mu.Lock()
	r.expressions = executor
	r.mu.Unlock()
}
