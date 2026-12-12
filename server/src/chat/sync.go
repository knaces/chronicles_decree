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

// SyncSnapshot builds the full current view. The epoch/seq cursor is captured
// before the reads so a commit that lands during them is replayed by seq
// rather than lost; the history window is deduped by row id.
func (m *Manager) SyncSnapshot(ctx context.Context, chatID int64) (ChatSyncSnapshot, error) {
	epoch, seq, turn := m.turns.state(chatID)
	win, err := m.store.ListChatTurnsWindow(ctx, chatID, storage.TurnWindowQuery{Limit: storage.DefaultTurnWindow})
	if err != nil {
		return ChatSyncSnapshot{}, err
	}
	if turn == nil {
		derived, _, _, err := m.deriveTurn(ctx, chatID)
		if err != nil {
			return ChatSyncSnapshot{}, err
		}
		turn = derived
	}

	out := ChatSyncSnapshot{
		Epoch: epoch, Seq: seq, History: dedupeTurns(win.Turns),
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

// dedupeTurns keeps one row per id: a committed row can appear in both the
// history window and the current-turn read.
func dedupeTurns(turns []storage.ChatTurn) []storage.ChatTurn {
	out := make([]storage.ChatTurn, 0, len(turns))
	seen := make(map[int64]bool, len(turns))
	for _, turn := range turns {
		if turn.ID != 0 {
			if seen[turn.ID] {
				continue
			}
			seen[turn.ID] = true
		}
		out = append(out, turn)
	}
	return out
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
