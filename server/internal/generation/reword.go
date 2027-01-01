package generation

// reword.go lets a second model word a finished reply anew. The new text joins
// the reply as another swipe; nothing it says is run as a command.

import (
	"context"
	"encoding/json"
	"log/slog"
	"regexp"
	"strings"

	"chronicles-decree/server/internal/api"
	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/provider"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

// rewordPayload is the chat reword action. Direction says what to change this
// once; empty leaves it to the instruction of the profile.
type rewordPayload struct {
	RowID     string `json:"row_id"`
	Direction string `json:"direction,omitempty"`
}

type rewordExecutor struct{ m *Manager }

// Run implements Executor. The call sees the reply and no story, so it costs
// little and leaves the chat's cached prompt alone.
func (e rewordExecutor) Run(ctx context.Context, job *JobHandle) (map[string]any, error) {
	m := e.m
	if m.providers == nil {
		return nil, apperr.NotConfigured("reply pipeline is not configured")
	}
	var p rewordPayload
	if err := decodePayloadMap(job.Payload(), &p); err != nil {
		return nil, err
	}
	chatID := job.Owner().ID
	row, err := m.chat.Reply(ctx, chatID, p.RowID)
	if err != nil {
		return nil, err
	}
	resolved, err := m.resolveConnection(ctx, ConnectionQuery{ChatID: chatID, CallKind: CallReword})
	if err != nil {
		return nil, err
	}
	r := &replyRun{m: m, j: job.ref(), ctx: ctx, chatID: chatID}
	res := r.streamStageMessages(resolved, rewordMessages(resolved.Instruction, p.Direction, row.Text), scroll.Payload{}, nil, nil,
		provider.CallTag{Purpose: "reword"})
	switch {
	case res.canceled:
		return nil, context.Canceled
	case res.err != nil:
		return nil, res.err
	case res.cutOff:
		return nil, &apperr.Error{Code: apperr.CodeUpstream, Message: "The length limit ended the reworded text, so the reply stays as it was. Set a larger response size on the rewording connection."}
	}
	text := cleanReworded(res.raw)
	if text == "" {
		return nil, &apperr.Error{Code: apperr.CodeUpstream, Message: "the rewording model returned an empty text"}
	}
	err = m.chat.AddRewording(ctx, chatID, row.ID, row.Text, text)
	if apperr.Is(err, apperr.CodeConflict) || apperr.Is(err, apperr.CodeNotFound) {
		// The story went on or the reply changed meanwhile: it stays as it is.
		return map[string]any{"row_id": row.ID, "dropped": true}, nil
	}
	if err != nil {
		return nil, err
	}
	if row, err = m.chat.GetRow(context.WithoutCancel(ctx), chatID, row.ID); err == nil {
		job.EmitRow(row)
	}
	return map[string]any{"row_id": p.RowID}, nil
}

func rewordMessages(instruction, direction, text string) []api.Message {
	if direction = strings.TrimSpace(direction); direction != "" {
		direction = "This time, do the following, even where it goes against a rule above: " + direction
	}
	return []api.Message{
		{Role: "system", Content: joinNonEmpty("\n\n", instruction, direction)},
		{Role: "user", Content: "<reply>\n" + text + "\n</reply>"},
	}
}

var rewordTag = regexp.MustCompile(`</?reply>`)

func cleanReworded(answer string) string {
	return strings.TrimSpace(rewordTag.ReplaceAllString(vals.StripThinking(answer), ""))
}

// submitReword queues the rewording a command asks for. A rule may ask for a
// reply twice; the first one counts.
func (m *Manager) submitReword(ctx context.Context, chatID string, inv commands.Invocation) (commands.Result, error) {
	rowID, direction, err := commands.ReplyTarget(inv)
	if err != nil {
		return commands.Result{}, err
	}
	if err := m.chat.MayChangeTexts(ctx, chatID, inv.Meta); err != nil {
		return commands.Result{}, err
	}
	if inv.Meta.Unfinished {
		return commands.Result{Kind: commands.ResultToast, Message: "An unfinished reply is not reworded"}, nil
	}
	if direction, err = commands.NormalizeCommandText(direction); err != nil {
		return commands.Result{}, err
	}
	row, err := m.chat.Reply(ctx, chatID, rowID)
	if err != nil {
		return commands.Result{}, err
	}
	payload, err := json.Marshal(rewordPayload{RowID: row.ID, Direction: direction})
	if err != nil {
		return commands.Result{}, apperr.Internal(err)
	}
	res, err := m.SubmitFollowUp(ctx, SubmitRequest{
		Owner: Owner{Kind: OwnerChat, ID: chatID}, Type: "reword", Payload: payload, IdempotencyKey: newCommandKey(),
	})
	if apperr.Is(err, apperr.CodeConflict) && inv.Meta.Context != commands.ContextComposer {
		return commands.Result{Kind: commands.ResultToast, Message: "The reply is being reworded already"}, nil
	}
	if err != nil {
		return commands.Result{}, err
	}
	return commands.Result{
		Kind:    commands.ResultJobStart,
		Message: "Rewording queued",
		Data: map[string]any{
			"action_id": res.Action.ID, "job_id": res.JobID, "type": "reword", "state": string(res.Action.State),
		},
	}, nil
}

// stopRewordings cancels the rewordings of a chat, running and queued, when a
// text action joins: the user answered what they read, and the call may hold the
// only place of a local program.
func (m *Manager) stopRewordings(ctx context.Context, owner Owner) {
	m.mu.Lock()
	var queued []Action
	for _, rec := range m.actions {
		if rec.Kind == KindReword && rec.Owner == owner && rec.State == stateQueued {
			queued = append(queued, rec.Action)
		}
	}
	var stop []context.CancelFunc
	for _, j := range m.jobs {
		if j.kindValue == KindReword && j.ownerValue == owner && j.state == stateRunning {
			m.cancelApplied[j.actionIDValue] = true
			stop = append(stop, j.cancel)
		}
	}
	m.mu.Unlock()
	for _, cancel := range stop {
		cancel()
	}
	if len(queued) == 0 {
		return
	}
	if err := m.ownerWrite(ctx, owner, func(tx storage.Tx) error {
		for _, act := range queued {
			if _, err := markActionTerminalTx(ctx, tx, owner, act.ID, act.Revision, stateCancelled, "{}", m.nowMs()); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		slog.Warn("generation: queued rewordings stay", "owner", owner.ID, "error", err)
		return
	}
	for _, act := range queued {
		m.dropQueued(owner, act.ID)
	}
}
