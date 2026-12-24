package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/compress"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

var _ commands.DataExecutor = (*Manager)(nil)

// ExecuteData implements commands.DataExecutor for committed chat-row turn
// data commands (scope chat, target turn, fields summary and compressed_text).
// It holds the chat session, enforces the live-action guard (owner context
// bypass preserved), flushes pending selections first, and reads committed rows
// without ever targeting the uncommitted overlay tail. Summary writes go
// through the rows-owner editRowSummaryTx (revision CAS/bump, no FTS or
// compression changes); non-empty compressed_text writes go through
// compress.WriteCompressed so compress remains the sole non-empty compression
// writer.
func (m *Manager) ExecuteData(ctx context.Context, cmd commands.DataCommand, inv commands.Invocation) (commands.Result, error) {
	if cmd.Scope != commands.ScopeChat {
		return commands.Result{}, apperr.Validation("unsupported data command", "scope must be chat")
	}
	if strings.TrimSpace(cmd.Target) != "turn" {
		return commands.Result{}, apperr.Validation("unsupported data command", "target must be turn")
	}
	if !cmd.HasField {
		return commands.Result{}, apperr.Validation("invalid data command", "field is required")
	}
	field := strings.TrimSpace(cmd.Field)
	isSummary := field == "summary"
	isCompressed := field == "compressed_text"
	if !isSummary && !isCompressed {
		return commands.Result{}, apperr.Validation("unsupported data field", "field must be summary or compressed_text")
	}

	chatID := strings.TrimSpace(inv.Meta.ChatID)
	if chatID == "" {
		return commands.Result{}, apperr.Validation("invalid data command", "chat id is required")
	}
	sel := cmd.Selector
	hasSelector := strings.TrimSpace(sel.TurnID) != "" || sel.Back != nil || sel.Role != "" ||
		sel.Origin != "" || sel.Owner != "" || sel.NewestReply
	if !hasSelector {
		return commands.Result{}, apperr.Validation("invalid turn selector", "a turn selector is required")
	}
	if sel.Back != nil && *sel.Back < 0 {
		return commands.Result{}, apperr.Validation("invalid turn selector", "back must be >= 0")
	}
	if sel.NewestReply {
		owner := strings.TrimSpace(sel.Owner)
		if owner == "" {
			owner = strings.TrimSpace(cmd.Entry)
		}
		if owner == "" {
			return commands.Result{}, apperr.Validation("invalid turn selector", "reply owner is required")
		}
	}

	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return commands.Result{}, err
	}
	var pending []scroll.Change
	defer m.releaseAndPublish(sess, &pending)
	if err := m.checkLiveAction(ctx, chatID); err != nil {
		return commands.Result{}, err
	}
	flushed, ferr := m.flushDirtyWithSession(ctx, sess, chatID)
	if ferr != nil {
		return commands.Result{}, ferr
	}
	pending = flushed
	var (
		res    commands.Result
		change *scroll.Change
	)
	runErr := func() error {
		var rows []Row
		if err := sess.DB.Read(ctx, func(tx storage.Tx) error {
			var lerr error
			rows, lerr = m.listAllRowsTx(ctx, tx)
			return lerr
		}); err != nil {
			return err
		}
		selected, err := selectCommittedTurnRow(rows, cmd)
		if err != nil {
			return err
		}
		if isSummary {
			now := m.nowMs()
			if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
				_, err := m.editRowSummaryTx(ctx, tx, selected.ID, selected.Revision, cmd.Value, now)
				return err
			}); err != nil {
				return err
			}
			rowID := selected.ID
			res = commands.Result{
				Kind:    commands.ResultSummaryWrite,
				Message: "row summary updated",
				Data:    map[string]any{"row_id": rowID, "field": "summary"},
			}
			change = &scroll.Change{
				ChatID:        chatID,
				Kind:          scroll.ChangeSummary,
				OldestTouched: rowID,
				RefID:         rowID,
			}
			return nil
		}

		written, err := compress.WriteCompressed(ctx, sess.DB, selected.ID, selected.Text, cmd.Value, "", "", m.clock())
		if err != nil {
			return err
		}
		if written {
			rowID := selected.ID
			res = commands.Result{
				Kind:    commands.ResultRowChange,
				Message: "row compressed text updated",
				Data:    map[string]any{"row_id": rowID, "field": "compressed_text", "written": true},
			}
			change = &scroll.Change{
				ChatID:        chatID,
				Kind:          scroll.ChangeCompression,
				OldestTouched: rowID,
				RefID:         rowID,
			}
			return nil
		}
		res = commands.Result{
			Kind:    commands.ResultToast,
			Message: "compressed text not written (stale, already compressed, or leased)",
			Data:    map[string]any{"row_id": selected.ID, "field": "compressed_text", "written": false},
		}
		return nil
	}()
	sess.Release()
	m.publishChanges(pending)
	pending = nil
	if runErr != nil {
		return commands.Result{}, runErr
	}
	if change != nil {
		m.publish(*change)
	}
	return res, nil
}

// selectCommittedTurnRow resolves cmd.Selector over committed rows ordered
// (position, id).
func selectCommittedTurnRow(rows []Row, cmd commands.DataCommand) (Row, error) {
	sel := cmd.Selector
	turnID := strings.TrimSpace(sel.TurnID)
	if turnID != "" {
		for i := len(rows) - 1; i >= 0; i-- {
			if rows[i].ID != turnID {
				continue
			}
			if !rowMatchesFilters(rows[i], sel, strings.TrimSpace(sel.Owner)) {
				return Row{}, apperr.NotFound("turn not found")
			}
			return rows[i], nil
		}
		return Row{}, apperr.NotFound("turn not found")
	}
	if sel.NewestReply {
		owner := strings.TrimSpace(sel.Owner)
		if owner == "" {
			owner = strings.TrimSpace(cmd.Entry)
		}
		for i := len(rows) - 1; i >= 0; i-- {
			row := rows[i]
			if row.Role != "assistant" || row.Origin == "greeting" {
				continue
			}
			if sel.Role != "" && row.Role != sel.Role {
				continue
			}
			if sel.Origin != "" && !rowMatchesOrigin(row, sel.Origin) {
				continue
			}
			if !rowOwnerMatches(row, owner) {
				continue
			}
			return row, nil
		}
		return Row{}, apperr.NotFound("turn not found")
	}
	back := 0
	if sel.Back != nil {
		back = *sel.Back
	}
	remaining := back
	for i := len(rows) - 1; i >= 0; i-- {
		row := rows[i]
		if !rowMatchesFilters(row, sel, strings.TrimSpace(sel.Owner)) {
			continue
		}
		if remaining == 0 {
			return row, nil
		}
		remaining--
	}
	return Row{}, apperr.NotFound("turn not found")
}

func rowMatchesFilters(row Row, sel commands.RowSelector, owner string) bool {
	if sel.Role != "" && row.Role != sel.Role {
		return false
	}
	if sel.Origin != "" && !rowMatchesOrigin(row, sel.Origin) {
		return false
	}
	if owner != "" && !rowOwnerMatches(row, owner) {
		return false
	}
	return true
}

func rowMatchesOrigin(row Row, origin string) bool {
	if origin == "normal" {
		return row.Origin == ""
	}
	return row.Origin == origin
}

func rowOwnerMatches(row Row, identity string) bool {
	switch identity {
	case "universe":
		if row.Origin == "universe" {
			return true
		}
		// Normal main scene replies belong to the universe identity so
		// /lastreply self resolves the primary reply from its reply context.
		return row.Role == "assistant" && row.Origin == "" && row.MemberID == ""
	case "party":
		return row.Origin == "party"
	case "user":
		return row.Role == "user"
	default:
		return row.MemberID == identity
	}
}
