package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
)

// turnMainRef builds the payload main for a referenced committed row. A row id
// of 0 means there is no reference: the pull continues from the tail.
func turnMainRef(turnID int64) scroll.Main {
	if turnID <= 0 {
		return scroll.Main{Kind: scroll.MainContinue}
	}
	return scroll.Main{Kind: scroll.MainTurnRefs, TurnIDs: []int64{turnID}}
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
