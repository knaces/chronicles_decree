// Current-turn scope derivation: the one owner of "what is the current turn"
// (D-169 S1). A boundary is a user row or a greeting row; the turn is the
// boundary row plus every row ordered after it by (position, id).
package chat

import (
	"context"
	"fmt"

	"chronicles-decree/server/src/storage"
)

// isBoundary reports whether a committed row opens a new turn. This is the
// only boundary predicate in the codebase.
func isBoundary(t storage.ChatTurn) bool {
	return t.Role == "user" || t.Origin == "greeting" || t.Meta.OwnerKind == "greeting"
}

// turnEdgeAfter reports whether a is ordered after b by (position, id).
// Position alone is insufficient: two rows can share a position.
func turnEdgeAfter(a, b storage.ChatTurn) bool {
	if a.Position != b.Position {
		return a.Position > b.Position
	}
	return a.ID > b.ID
}

// turnScope is one full-history derivation: the overlay turn, the boundary row
// it anchors on, and the tail rows after that boundary.
type turnScope struct {
	Turn     *CurrentTurn
	Boundary storage.ChatTurn
	Tail     []storage.ChatTurn
	Found    bool
}

// inTail reports whether row belongs to the current turn's tail by
// (position, id).
func (s turnScope) inTail(row storage.ChatTurn) bool {
	return s.Found && turnEdgeAfter(row, s.Boundary)
}

// deriveTurnScope computes the scope from full history. turns must be in
// display order (position, id), as ListChatTurns returns them.
func deriveTurnScope(chatID int64, turns []storage.ChatTurn) turnScope {
	scope := turnScope{Turn: &CurrentTurn{index: map[string]*Slot{}}}
	for _, row := range turns {
		if !isBoundary(row) {
			continue
		}
		if !scope.Found || turnEdgeAfter(row, scope.Boundary) {
			scope.Boundary = row
			scope.Found = true
		}
	}
	if !scope.Found {
		return scope
	}

	turn := scope.Turn
	turn.AnchorID = scope.Boundary.ID
	turn.ParentID = scope.Boundary.ParentID
	if turn.ParentID == 0 {
		turn.ParentID = scope.Boundary.Meta.ReplyToTurnID
	}
	turn.Position = scope.Boundary.Position

	// A boundary slot is a committed identity slot: the row is the render
	// source, so the slot carries no candidates and never streams.
	identity := &Slot{
		Key: "user", Member: 0, ParentID: turn.ParentID,
		Committed: scope.Boundary.ID, Reserved: scope.Boundary.Position,
		Role: scope.Boundary.Role, Meta: scope.Boundary.Meta,
	}
	if scope.Boundary.Role != "user" {
		identity.Key = "greeting"
		identity.Locked = true
	}
	turn.Slots = append(turn.Slots, identity)
	turn.index[identity.Key] = identity

	for _, row := range turns {
		if !turnEdgeAfter(row, scope.Boundary) {
			continue
		}
		scope.Tail = append(scope.Tail, row)
		appendDerivedSlot(turn, row)
	}

	// An empty tail after a user boundary is a prompt with no reply yet: the
	// reserved main slot stays pending. A greeting boundary has no reply slot.
	if len(scope.Tail) == 0 && scope.Boundary.Role == "user" {
		main := &Slot{
			Key: "main", TmpID: fmt.Sprintf("TMP_derived_%d_main", chatID),
			ParentID: scope.Boundary.ID, Reserved: scope.Boundary.Position + 1000,
			Pending: true, Role: "assistant",
			Meta: storage.TurnMeta{
				Slot: "main", Phase: "reply", OwnerKind: "universe",
				TargetKind: "user", ReplyToTurnID: scope.Boundary.ID,
				AnchorTurnID: scope.Boundary.ID,
			},
		}
		turn.Slots = append(turn.Slots, main)
		turn.index[main.Key] = main
	}
	return scope
}

// appendDerivedSlot adds one committed tail row under its stable slot key,
// keeping keys unique when legacy rows share a slot name.
func appendDerivedSlot(turn *CurrentTurn, row storage.ChatTurn) {
	key := slotLegacyKey(row)
	if _, exists := turn.index[key]; exists {
		key = fmt.Sprintf("%s:%d", key, row.ID)
	}
	slot := slotFromRow(row, key)
	if isBoundary(row) {
		// A boundary row is never a rendering candidate; tails contain none,
		// but the guard keeps the invariant local to the derivation.
		slot.Candidates = nil
	}
	turn.Slots = append(turn.Slots, slot)
	turn.index[key] = slot
}

// deriveTurn derives the current turn from full history in one scan.
func (m *Manager) deriveTurn(ctx context.Context, chatID int64) (*CurrentTurn, storage.ChatTurn, bool, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil, storage.ChatTurn{}, false, err
	}
	scope := deriveTurnScope(chatID, turns)
	return scope.Turn, scope.Boundary, scope.Found, nil
}

// ensureDerived returns the live turn, installing the derived scope when the
// chat has no live turn yet.
func (m *Manager) ensureDerived(ctx context.Context, chatID int64) (*CurrentTurn, error) {
	if _, _, live := m.turns.state(chatID); live != nil {
		return live, nil
	}
	turn, _, found, err := m.deriveTurn(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, nil
	}
	return m.turns.EnsureDerived(chatID, turn), nil
}

// settleLocked commits every uncommitted slot that streamed text and drops the
// rest, then optionally seals the turn. The caller holds the chat lock; row
// writes happen after the turn lock releases (lock order chat -> storage ->
// tm.mu). token == "" settles the live turn; a replaced token is a no-op.
func (m *Manager) settleLocked(ctx context.Context, chatID int64, token string, seal bool) error {
	if err := m.flushSelectionsLocked(ctx, chatID); err != nil {
		return err
	}
	commits, ok := m.turns.settleTake(chatID, token)
	if !ok {
		return nil
	}
	for _, s := range commits {
		meta := s.Meta
		if meta.Slot == "" {
			meta.Slot = s.Key
		}
		meta.Prompt = s.Prompt
		stampJobCorrelation(ctx, &meta)
		var member *int64
		if s.Member > 0 {
			id := s.Member
			member = &id
		}
		role := s.Role
		if role == "" {
			role = "assistant"
		}
		row, err := m.store.AppendChatTurnAtMeta(ctx, chatID, role, member, s.Text, s.Summary, s.Origin, s.Reserved, meta)
		if err != nil {
			m.turns.DropSlot(chatID, "", s.Key)
			return err
		}
		m.turns.settleCommit(chatID, s, row.ID)
	}
	if seal {
		m.turns.DropTurn(chatID)
	}
	return nil
}

// settleStop settles one interrupted generation without sealing: the streamed
// prefix commits at its reserved position and the turn stays current with its
// candidates intact (no stop marker, no second settlement path).
func (m *Manager) settleStop(ctx context.Context, chatID int64, token string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.settleLocked(ctx, chatID, token, false)
}

// Settle commits any pending text and optionally seals the current turn. Close
// and the out-of-turn writers call it; the reply pipeline settles itself.
func (m *Manager) Settle(ctx context.Context, chatID int64, seal bool) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.settleLocked(ctx, chatID, "", seal)
}
