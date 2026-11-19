package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/storage"
)

func (m *Manager) partyResultsFromDraftKeys(ctx context.Context, chatID int64, keys []string) []partyResult {
	names := m.memberNameMap(ctx, chatID)
	out := []partyResult{}
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	for _, key := range keys {
		d := m.drafts[chatID][key]
		if d == nil || len(d.variants) == 0 {
			continue
		}
		out = append(out, partyResult{
			Member: d.ownerMember, Name: names[d.ownerMember],
			Text: d.variants[d.index].Text, DraftKey: key,
		})
	}
	return out
}

// mainDraftText returns the selected variant of a group's main reply.
func (m *Manager) mainDraftText(chatID int64, groupID string) string {
	m.draftMu.Lock()
	defer m.draftMu.Unlock()
	d := m.drafts[chatID][draftKeyFor(groupID, "main")]
	if d == nil || len(d.variants) == 0 {
		return ""
	}
	idx := d.index
	if idx < 0 || idx >= len(d.variants) {
		idx = 0
	}
	return d.variants[idx].Text
}

// mainTurnReply returns a group's committed main reply text.
func mainTurnReply(turns []storage.ChatTurn) string {
	for _, t := range turns {
		slot := t.Meta.Slot
		if slot == "" {
			slot = defaultSlot(t)
		}
		if slot == "main" && t.Role == "assistant" {
			return t.Text
		}
	}
	return ""
}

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

func defaultKind(t storage.ChatTurn) string {
	switch t.Origin {
	case "greeting":
		return "greeting"
	case "party":
		return "party"
	case "universe":
		return "universe_reaction"
	default:
		return "reply"
	}
}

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
