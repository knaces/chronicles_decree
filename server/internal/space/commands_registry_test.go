package space

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/quickreply"
)

func TestInternalSpaceSharesCommandRegistryWithQuickReplies(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)

	// Built-in reserved names are rejected by the shared registry.
	if _, err := sp.QuickReplies.Create(ctx, quickreply.Input{
		Name: "Builtin Collision", Text: "hi", Shortcut: "/db",
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("builtin shortcut err = %v, want validation", err)
	}

	// A custom command registered on the space registry reserves its shortcut.
	err := sp.Commands.Register(commands.Command{
		Name:     "customcmd",
		Summary:  "test custom command",
		Contexts: []commands.Context{commands.ContextComposer},
		Handler: func(context.Context, commands.Invocation) (commands.Result, error) {
			return commands.Result{Kind: commands.ResultToast, Message: "ok"}, nil
		},
	})
	if err != nil {
		t.Fatalf("Register custom command: %v", err)
	}
	if _, err := sp.QuickReplies.Create(ctx, quickreply.Input{
		Name: "Custom Collision", Text: "hi", Shortcut: "/customcmd",
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("custom command shortcut err = %v, want validation", err)
	}
	reply, err := sp.QuickReplies.Create(ctx, quickreply.Input{
		Name: "Free Shortcut", Text: "hi", Shortcut: "/freecmd",
	})
	if err != nil || reply.Shortcut != "/freecmd" {
		t.Fatalf("free shortcut = %+v, %v", reply, err)
	}
}
