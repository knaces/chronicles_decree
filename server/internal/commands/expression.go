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
	rowID, text, err := replyTarget(inv)
	if err != nil {
		return Result{}, err
	}
	name, err := NormalizeCommandText(text)
	if err != nil {
		return Result{}, err
	}
	if name == "" {
		return Result{}, apperr.Validation("invalid /expression command", "usage: /expression [turn=<id>] <name>|none")
	}
	return executor.ExecuteExpression(ctx, ExpressionCommand{RowID: rowID, Name: strings.ToLower(name)}, inv)
}

// SetExpressionExecutor wires /expression.
func (r *Registry) SetExpressionExecutor(executor ExpressionExecutor) {
	r.mu.Lock()
	r.expressions = executor
	r.mu.Unlock()
}
