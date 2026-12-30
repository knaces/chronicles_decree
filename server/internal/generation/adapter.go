package generation

import (
	"context"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/storage"
)

// PendingImages returns the image requests of a chat that are not finished: those
// that wait in its queue and those that run, whether or not they have a row yet.
func (m *Manager) PendingImages(ctx context.Context, chatID string) ([]ImagePayload, error) {
	var out []ImagePayload
	err := m.chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
		actions, err := listNonTerminalActionsTx(ctx, tx, Owner{Kind: OwnerChat, ID: chatID})
		for _, act := range actions {
			if act.Type != "image" {
				continue
			}
			p, derr := DecodeImagePayload(act.Payload)
			if derr != nil {
				return derr
			}
			out = append(out, p)
		}
		return err
	})
	return out, err
}

// SubmitAction implements commands.ActionQueue for /image, /party and /reword. The chat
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
		if rowID := inv.Meta.Reply.RowID; m.opts.AutoPicture != nil && inv.Meta.Context != commands.ContextComposer && rowID != "" {
			if payload, err = m.opts.AutoPicture(ctx, chatID, rowID, mode, prompt); err != nil {
				return commands.Result{}, err
			}
			if payload == nil {
				return commands.Result{Kind: commands.ResultToast, Message: "The picture waits until the limit has room"}, nil
			}
		}
		return m.SubmitImage(ctx, chatID, payload, newCommandKey())
	case "reword":
		return m.submitReword(ctx, chatID, inv)
	case "party":
		res, err := m.SubmitFollowUp(ctx, SubmitRequest{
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

// SubmitImage queues a chat picture for a command.
func (m *Manager) SubmitImage(ctx context.Context, chatID string, payload json.RawMessage, key string) (commands.Result, error) {
	res, err := m.SubmitFollowUp(ctx, SubmitRequest{
		Owner: Owner{Kind: OwnerChat, ID: chatID}, Type: "image", Payload: payload, IdempotencyKey: key,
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
}

// FollowUp is an action a running job queued. Its request replays the action,
// so whoever watches the job can watch the action too.
type FollowUp struct {
	Type           string          `json:"type"`
	Payload        json.RawMessage `json:"payload"`
	IdempotencyKey string          `json:"idempotency_key"`
}

// SubmitFollowUp submits an action and, when a job asked for it, names it in the
// job's stream: nobody posted it, so no client would know of it otherwise.
func (m *Manager) SubmitFollowUp(ctx context.Context, req SubmitRequest) (SubmitResult, error) {
	res, err := m.Submit(ctx, req)
	if j := jobFromContext(ctx); j != nil && err == nil {
		j.emitArtifact("action", FollowUp{Type: req.Type, Payload: req.Payload, IdempotencyKey: req.IdempotencyKey})
	}
	return res, err
}
