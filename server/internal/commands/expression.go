package commands

import (
	"context"

	"chronicles-decree/server/internal/apperr"
)

// ExpressionCommand is one parsed /expression command. RowID is empty for the
// newest reply. Name is a feeling, or the id or tags of a picture; "none" clears.
type ExpressionCommand struct {
	RowID string
	Name  string
}

// ExpressionExecutor stores the feeling and the background a reply shows.
type ExpressionExecutor interface {
	ExecuteExpression(ctx context.Context, cmd ExpressionCommand, inv Invocation) (Result, error)
	ExecuteBackground(ctx context.Context, cmd BackgroundCommand, inv Invocation) (Result, error)
	ExecuteScene(ctx context.Context, cmd SceneCommand, inv Invocation) (Result, error)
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
	if (name == "" || name == "null") && inv.Meta.Context == ContextGenerated {
		// The search in a rule found nothing: the reply stays as it is.
		return Result{Kind: ResultToast, Message: "no expression given"}, nil
	}
	if name == "" {
		return Result{}, apperr.Validation("invalid /expression command", "usage: /expression [turn=<id>] <name>|<picture id or tags>|none")
	}
	return executor.ExecuteExpression(ctx, ExpressionCommand{RowID: rowID, Name: name}, inv)
}

// SetExpressionExecutor wires /expression, /background and /scene.
func (r *Registry) SetExpressionExecutor(executor ExpressionExecutor) {
	r.mu.Lock()
	r.expressions = executor
	r.mu.Unlock()
}
