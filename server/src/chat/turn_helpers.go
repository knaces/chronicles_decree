package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/storage"
)

// mainTurnReply returns a turn set's committed main reply text.
func mainTurnReply(turns []storage.ChatTurn) string {
	for _, t := range turns {
		slot := defaultSlot(t)
		if slot == "main" && t.Role == "assistant" {
			return t.Text
		}
	}
	return ""
}

// defaultSlot maps a stored turn to its stable current-turn slot key.
func defaultSlot(t storage.ChatTurn) string {
	if t.Meta.Slot != "" {
		return t.Meta.Slot
	}
	if t.Origin == "greeting" {
		return "greeting"
	}
	if t.Member != nil && *t.Member > 0 {
		return fmt.Sprintf("party:%d", *t.Member)
	}
	if t.Origin == "universe" {
		return "universe:1"
	}
	return "main"
}

// partyResultsFromTurns collects party replies for a universe reaction.
func (m *Manager) partyResultsFromTurns(ctx context.Context, chatID int64, turns []storage.ChatTurn) []partyResult {
	names := m.memberNameMap(ctx, chatID)
	out := []partyResult{}
	for _, t := range turns {
		if t.Origin != "party" || t.Member == nil {
			continue
		}
		out = append(out, partyResult{
			Member: *t.Member, Name: names[*t.Member], Text: t.Text, TurnID: t.ID,
		})
	}
	return out
}

func containsInt64(values []int64, target int64) bool {
	for _, v := range values {
		if v == target {
			return true
		}
	}
	return false
}
