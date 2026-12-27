package commands

import (
	"context"
	"math/rand/v2"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/pictures"
	"chronicles-decree/server/internal/script"
)

// scriptEnv lets the expressions of one command read the chat's extension
// records, loaded when the first name is looked up.
func (r *Registry) scriptEnv(ctx context.Context, meta RequestMeta) script.Env {
	var values map[string]any
	return pictures.InScript(script.Env{
		Rand: rand.IntN,
		Lookup: func(name string) (any, bool, error) {
			if values == nil {
				values = map[string]any{}
				if executor := r.storeExecutor(); executor != nil && strings.TrimSpace(meta.ChatID) != "" {
					var err error
					if values, err = executor.StoreValues(ctx, meta.ChatID, meta.Character); err != nil {
						return nil, false, err
					}
				}
			}
			value, ok := values[name]
			return value, ok, nil
		},
	}, func() ([]pictures.Gallery, error) {
		executor := r.storeExecutor()
		if executor == nil || strings.TrimSpace(meta.ChatID) == "" {
			return nil, nil
		}
		return executor.Galleries(ctx, meta.ChatID, meta.Character)
	})
}

// expandArgs replaces {{= expression }} in the arguments. The command name is
// already known, so a result can never become another command.
func (r *Registry) expandArgs(ctx context.Context, inv *Invocation) error {
	if !strings.Contains(inv.ArgText, script.Open) {
		return nil
	}
	text, err := script.Expand(inv.ArgText, r.scriptEnv(ctx, inv.Meta))
	if err != nil {
		return err
	}
	inv.ArgText, inv.Args = text, strings.Fields(text)
	return nil
}

// executeIf runs the chosen command of "/if condition :: /command [::
// /command]" as if it had been given alone. The second one may be another /if.
func (r *Registry) executeIf(ctx context.Context, inv Invocation) (Result, error) {
	env := r.scriptEnv(ctx, inv.Meta)
	for range maxConditions {
		text, err := script.Choose(inv.ArgText, env)
		if err != nil {
			return Result{}, err
		}
		if text == "" {
			return Result{Kind: ResultToast, Message: "condition not met"}, nil
		}
		next, _, err := r.Parse(text)
		if err != nil || next.Name != inv.Name {
			return r.Execute(ctx, text, inv.Meta)
		}
		inv.ArgText = next.ArgText
	}
	return Result{}, apperr.Validation("invalid /if command", "too many conditions in one command")
}

// maxConditions bounds one chain of /if ... :: ... :: /if ...
const maxConditions = 32

func (r *Registry) executeCalc(ctx context.Context, inv Invocation) (Result, error) {
	if strings.TrimSpace(inv.ArgText) == "" {
		return Result{}, apperr.Validation("invalid /calc command", "usage: /calc <expression>")
	}
	value, err := script.Eval(inv.ArgText, r.scriptEnv(ctx, inv.Meta))
	if err != nil {
		return Result{}, err
	}
	text, err := script.Text(value)
	if err != nil {
		return Result{}, err
	}
	return Result{Kind: ResultToast, Message: text, Data: map[string]any{"value": value}}, nil
}
