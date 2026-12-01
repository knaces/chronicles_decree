// Chat sync snapshots and subscriptions (Phase 1B).
//
// The snapshot is the authoritative client view: the newest history window,
// the current turn (live buffer or derived from history), and active jobs.
// The event stream carries a per-chat monotonic seq; a client that cannot
// replay from its cursor falls back to a fresh snapshot.
package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/storage"
)

// ChatSyncSnapshot is the full client state for one chat.
type ChatSyncSnapshot struct {
	Epoch       int64              `json:"epoch"`
	Seq         int64              `json:"seq"`
	History     []storage.ChatTurn `json:"history"`
	CurrentTurn ChatSyncTurn       `json:"current_turn"`
	Jobs        []JobView          `json:"jobs,omitempty"`
}

// ChatSyncTurn is the current-turn view (the newest prompt or greeting).
type ChatSyncTurn struct {
	AnchorID int64      `json:"anchor_id"`
	ParentID int64      `json:"parent_id,omitempty"`
	Position float64    `json:"position,omitempty"`
	Locked   bool       `json:"locked,omitempty"`
	Slots    []SyncSlot `json:"slots"`
}

// ChatSyncCheck is the cheap health response.
type ChatSyncCheck struct {
	Epoch    int64 `json:"epoch"`
	Seq      int64 `json:"seq"`
	AnchorID int64 `json:"anchor_id,omitempty"`
	Healthy  bool  `json:"healthy"`
}

// ChatSyncSubscription is one live sync stream attachment.
type ChatSyncSubscription struct {
	Epoch    int64
	Seq      int64
	Snapshot *ChatSyncSnapshot
	Replay   []SyncEvent
	Live     <-chan SyncEvent
	cancel   func()
}

// Close releases the live subscriber.
func (s *ChatSyncSubscription) Close() {
	if s != nil && s.cancel != nil {
		s.cancel()
		s.cancel = nil
	}
}

// SyncSnapshot builds the full current view. The history window is read
// first, then the live turn, so a just-committed row is represented by the
// live slot even if the window read raced the commit.
func (m *Manager) SyncSnapshot(ctx context.Context, chatID int64) (ChatSyncSnapshot, error) {
	win, err := m.store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{Limit: storage.DefaultTurnWindow})
	if err != nil {
		return ChatSyncSnapshot{}, err
	}
	epoch, seq, turn := m.turns.state(chatID)
	if turn == nil {
		turn = deriveCurrentTurn(chatID, win.Turns)
	}

	out := ChatSyncSnapshot{
		Epoch: epoch, Seq: seq, History: win.Turns,
		CurrentTurn: ChatSyncTurn{
			AnchorID: turn.AnchorID, ParentID: turn.ParentID,
			Position: turn.Position, Slots: slotsToSync(turn.Slots),
		},
		Jobs: m.ListJobs(chatID, true),
	}
	for _, slot := range turn.Slots {
		if slot.Locked {
			out.CurrentTurn.Locked = true
			break
		}
	}
	return out, nil
}

// SyncCheck verifies an epoch/seq pair without building the full snapshot.
func (m *Manager) SyncCheck(chatID, epoch, seq int64) ChatSyncCheck {
	curEpoch, curSeq, turn := m.turns.state(chatID)
	anchor := int64(0)
	if turn != nil {
		anchor = turn.AnchorID
	}
	healthy := (epoch == 0 || epoch == curEpoch) && seq <= curSeq
	return ChatSyncCheck{Epoch: curEpoch, Seq: curSeq, AnchorID: anchor, Healthy: healthy}
}

// SubscribeSync attaches to the chat stream. A matching epoch with a covered
// cursor replays non-delta events; otherwise it returns a fresh snapshot.
// Subscription happens before the snapshot is read, so no event is lost.
func (m *Manager) SubscribeSync(ctx context.Context, chatID, after, epoch int64) (*ChatSyncSubscription, error) {
	curEpoch, seq, live, cancel := m.turns.subscribe(chatID)
	sub := &ChatSyncSubscription{Epoch: curEpoch, Seq: seq, Live: live, cancel: cancel}

	if epoch != 0 && epoch == curEpoch && after > 0 {
		if replay, ok := m.turns.replay(chatID, after); ok {
			sub.Replay = replay
			return sub, nil
		}
	}
	snap, err := m.SyncSnapshot(ctx, chatID)
	if err != nil {
		sub.Close()
		return nil, err
	}
	sub.Snapshot = &snap
	return sub, nil
}

// deriveCurrentTurn recovers the frontier from committed history.
func deriveCurrentTurn(chatID int64, history []storage.ChatTurn) *CurrentTurn {
	turn := &CurrentTurn{index: map[string]*Slot{}}
	anchorIndex := -1
	for i := len(history) - 1; i >= 0; i-- {
		if history[i].Role == "user" {
			anchorIndex = i
			break
		}
	}
	if anchorIndex >= 0 {
		anchor := history[anchorIndex]
		turn.AnchorID = anchor.ID
		turn.ParentID = anchor.ParentID
		if turn.ParentID == 0 {
			turn.ParentID = anchor.Meta.ReplyToTurnID
		}
		turn.Position = anchor.Position
		user := &Slot{
			Key: "user", Member: 0, ParentID: turn.ParentID,
			Committed: anchor.ID, Reserved: anchor.Position,
			Candidates: []Candidate{{ID: fmt.Sprintf("db:%d", anchor.ID), Text: anchor.Text}},
			Role:       "user",
		}
		turn.Slots = append(turn.Slots, user)
		turn.index[user.Key] = user
		for _, row := range history[anchorIndex+1:] {
			if row.Role == "user" {
				continue
			}
			addDerivedSlot(turn, row)
		}
		if len(turn.Slots) == 1 {
			main := &Slot{
				Key: "main", TmpID: fmt.Sprintf("TMP_derived_%d_main", chatID),
				ParentID: anchor.ID, Reserved: anchor.Position + 1000, Pending: true,
				Role: "assistant",
				Meta: storage.TurnMeta{
					Slot: "main", Phase: "reply", OwnerKind: "universe",
					TargetKind: "user", ReplyToTurnID: anchor.ID, AnchorTurnID: anchor.ID,
				},
			}
			turn.Slots = append(turn.Slots, main)
			turn.index[main.Key] = main
		}
		return turn
	}

	for i := len(history) - 1; i >= 0; i-- {
		row := history[i]
		if row.Origin != "greeting" {
			continue
		}
		turn.AnchorID = row.ID
		turn.Position = row.Position
		slot := slotFromRow(row, "greeting")
		slot.Locked = true
		turn.Slots = append(turn.Slots, slot)
		turn.index[slot.Key] = slot
		return turn
	}
	return turn
}

// addDerivedSlot appends one committed row after the anchor, keeping keys
// unique when legacy rows share a slot name.
func addDerivedSlot(turn *CurrentTurn, row storage.ChatTurn) {
	key := slotLegacyKey(row)
	if _, exists := turn.index[key]; exists {
		key = fmt.Sprintf("%s:%d", key, row.ID)
	}
	slot := slotFromRow(row, key)
	turn.Slots = append(turn.Slots, slot)
	turn.index[key] = slot
}

func slotFromRow(row storage.ChatTurn, key string) *Slot {
	member := int64(0)
	if row.Member != nil {
		member = *row.Member
	}
	reasoning := ""
	if raw, ok := row.Meta.Extra["reasoning"].(string); ok {
		reasoning = raw
	}
	summary := ""
	if row.Summary != nil {
		summary = *row.Summary
	}
	parents := append([]int64(nil), row.ParentIDs...)
	parentID := row.ParentID
	if parentID == 0 {
		parentID = row.Meta.ReplyToTurnID
	}
	return &Slot{
		Key: key, Member: member, ParentID: parentID, Parents: parents,
		Committed: row.ID, Reserved: row.Position,
		Candidates: []Candidate{{
			ID: fmt.Sprintf("db:%d", row.ID), Text: row.Text,
			Reasoning: reasoning, Summary: summary, Prompt: row.Meta.Prompt,
		}},
		Role: row.Role, Origin: row.Origin, Meta: row.Meta,
	}
}
