package generation

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
)

// SubmitAction implements commands.ActionQueue for /image and /party. The chat
// id comes from inv.Meta.ChatID; a fresh server idempotency key is assigned
// per accepted invocation.
func (m *Manager) SubmitAction(ctx context.Context, kind string, inv commands.Invocation) (commands.Result, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	chatID := strings.TrimSpace(inv.Meta.ChatID)
	if chatID == "" {
		return commands.Result{}, apperr.Validation("chat id is required", "chat")
	}
	owner := Owner{Kind: OwnerChat, ID: chatID}
	switch kind {
	case "image":
		mode := "scene"
		args := inv.Args
		prompt := strings.TrimSpace(inv.ArgText)
		if len(args) == 0 && prompt != "" {
			args = strings.Fields(prompt)
		}
		if prompt == "" && len(inv.Args) > 0 {
			prompt = strings.TrimSpace(strings.Join(inv.Args, " "))
		}
		if len(args) > 0 && isImageMode(args[0]) {
			mode = args[0]
			prompt = strings.TrimSpace(strings.Join(args[1:], " "))
		}
		payload, err := json.Marshal(map[string]any{"mode": mode, "prompt": prompt})
		if err != nil {
			return commands.Result{}, apperr.Internal(err)
		}
		res, err := m.Submit(ctx, SubmitRequest{
			Owner:          owner,
			Type:           "image",
			Payload:        payload,
			IdempotencyKey: newCommandKey(),
		})
		if err != nil {
			return commands.Result{}, err
		}
		return commands.Result{
			Kind:    commands.ResultJobStart,
			Message: "Image generation queued",
			Data: map[string]any{
				"action_id": res.Action.ID,
				"job_id":    res.JobID,
				"type":      "image",
				"state":     string(res.Action.State),
			},
		}, nil
	case "party":
		res, err := m.Submit(ctx, SubmitRequest{
			Owner:          owner,
			Type:           "party",
			Payload:        json.RawMessage(`{}`),
			IdempotencyKey: newCommandKey(),
		})
		if err != nil {
			return commands.Result{}, err
		}
		return commands.Result{
			Kind:    commands.ResultJobStart,
			Message: "Party generation queued",
			Data: map[string]any{
				"action_id": res.Action.ID,
				"job_id":    res.JobID,
				"type":      "party",
				"state":     string(res.Action.State),
			},
		}, nil
	default:
		return commands.Result{}, apperr.Validation("unknown action kind", kind)
	}
}
