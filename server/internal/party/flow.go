package party

import (
	"context"
	"errors"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
	vals "chronicles-decree/server/internal/values"
)

func (m *Manager) getMemberRowTx(ctx context.Context, tx storage.Tx, memberID string) (storedMember, error) {
	sm, err := scanMember(tx.QueryRow(ctx,
		`SELECT `+memberColumns+` FROM party_member WHERE member_id = ?`, memberID))
	if errors.Is(err, storage.ErrNoRows) {
		return storedMember{}, apperr.NotFound("party member not found")
	}
	if err != nil {
		return storedMember{}, err
	}
	return sm, nil
}

// SetPresent sets persisted presence for one NPC member. The user row is
// fixed present and rejected. Setting the current value is a no-op.
func (m *Manager) SetPresent(ctx context.Context, chatID, memberID string, present bool) error {
	memberID = strings.TrimSpace(memberID)
	if memberID == "" {
		return apperr.Validation("invalid party member update", "member_id is required")
	}
	if memberID == UserMemberID {
		return apperr.Validation("invalid party member update", "user presence is fixed")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	now := m.nowMs()
	changed := false
	werr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		st, gerr := m.getMemberRowTx(ctx, tx, memberID)
		if gerr != nil {
			return gerr
		}
		if st.IsUser {
			return apperr.Validation("invalid party member update", "user presence is fixed")
		}
		if st.Member.Present == present {
			return nil
		}
		if _, uerr := tx.Exec(ctx,
			`UPDATE party_member SET present = ?, updated_at = ?, revision = revision + 1
			 WHERE member_id = ? AND is_user = 0`,
			boolToInt(present), now, memberID); uerr != nil {
			return uerr
		}
		changed = true
		return nil
	})
	sess.Release()
	if werr != nil {
		return werr
	}
	if changed {
		m.publishFlow(chatID)
	}
	return nil
}

// RecordLastSpoke records the turn on which one NPC member last spoke.
// Recording the stored turn is a no-op (no revision/updated_at, no publish).
func (m *Manager) RecordLastSpoke(ctx context.Context, chatID, memberID string, turn int) error {
	memberID = strings.TrimSpace(memberID)
	if memberID == "" {
		return apperr.Validation("invalid party member update", "member_id is required")
	}
	if memberID == UserMemberID {
		return apperr.Validation("invalid party member update", "user last spoke turn is fixed")
	}
	if turn < 0 {
		return apperr.Validation("invalid party member update", "turn must be >= 0")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	now := m.nowMs()
	changed := false
	werr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		st, gerr := m.getMemberRowTx(ctx, tx, memberID)
		if gerr != nil {
			return gerr
		}
		if st.IsUser {
			return apperr.Validation("invalid party member update", "user last spoke turn is fixed")
		}
		if st.Member.LastSpokeTurn == turn {
			return nil
		}
		if _, uerr := tx.Exec(ctx,
			`UPDATE party_member SET last_spoke_turn = ?, updated_at = ?, revision = revision + 1
			 WHERE member_id = ? AND is_user = 0`,
			turn, now, memberID); uerr != nil {
			return uerr
		}
		changed = true
		return nil
	})
	sess.Release()
	if werr != nil {
		return werr
	}
	if changed {
		m.publishFlow(chatID)
	}
	return nil
}

// SetToggleState updates one declared toggle's active state for a member.
// Setting the stored bool to the same value is a no-op (no revision/updated_at,
// no publish).
func (m *Manager) SetToggleState(ctx context.Context, chatID, memberID, name string, active bool) error {
	memberID = strings.TrimSpace(memberID)
	name = strings.TrimSpace(name)
	if memberID == "" {
		return apperr.Validation("invalid party member update", "member_id is required")
	}
	if memberID == UserMemberID {
		return apperr.Validation("invalid party member update", "user toggles are fixed")
	}
	if name == "" {
		return apperr.Validation("invalid party member update", "toggle name is required")
	}
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	now := m.nowMs()
	changed := false
	werr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		st, gerr := m.getMemberRowTx(ctx, tx, memberID)
		if gerr != nil {
			return gerr
		}
		if st.IsUser {
			return apperr.Validation("invalid party member update", "user toggles are fixed")
		}
		if _, ok := st.Member.Toggles[name]; !ok {
			return apperr.Validation("invalid party member update", "toggle is not declared: "+name)
		}
		if current, ok := st.Member.ToggleState[name].(bool); ok && current == active {
			return nil
		}
		state := vals.CloneMapNonNil(st.Member.ToggleState)
		state[name] = active
		encoded, eerr := encodeJSONField(state, "toggle_state_json")
		if eerr != nil {
			return eerr
		}
		if _, uerr := tx.Exec(ctx,
			`UPDATE party_member SET toggle_state_json = ?, updated_at = ?, revision = revision + 1
			 WHERE member_id = ? AND is_user = 0`,
			encoded, now, memberID); uerr != nil {
			return uerr
		}
		changed = true
		return nil
	})
	sess.Release()
	if werr != nil {
		return werr
	}
	if changed {
		m.publishFlow(chatID)
	}
	return nil
}

// ApplyPresence persists the sticky presence entries of one Selection in a
// single write transaction: every id mapped to true in sel.PresenceChanges is
// set present (revision + 1, updated_at clock) when it is not already present.
// False entries are ignored. One ChangePartyFlow notification publishes after the
// chat session is released; no-op applications publish nothing. Unknown ids
// return not found (transaction rolls back); the fixed user row rejects with
// validation.
func (m *Manager) ApplyPresence(ctx context.Context, chatID string, sel Selection) error {
	ids := make([]string, 0, len(sel.PresenceChanges))
	seen := make(map[string]bool, len(sel.PresenceChanges))
	for rawID, entering := range sel.PresenceChanges {
		if !entering {
			continue
		}
		id := strings.TrimSpace(rawID)
		if id == "" || seen[id] {
			continue
		}
		if id == UserMemberID {
			return apperr.Validation("invalid party presence", "user presence is fixed")
		}
		seen[id] = true
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return nil
	}
	sort.Strings(ids)
	sess, err := m.acquireExisting(ctx, chatID)
	if err != nil {
		return err
	}
	now := m.nowMs()
	changed := false
	werr := sess.DB.Write(ctx, func(tx storage.Tx) error {
		for _, id := range ids {
			st, gerr := m.getMemberRowTx(ctx, tx, id)
			if gerr != nil {
				return gerr
			}
			if st.IsUser {
				return apperr.Validation("invalid party presence", "user presence is fixed")
			}
			if st.Member.Present {
				continue
			}
			res, uerr := tx.Exec(ctx,
				`UPDATE party_member SET present = 1, updated_at = ?, revision = revision + 1
				 WHERE member_id = ? AND is_user = 0 AND present = 0`,
				now, id)
			if uerr != nil {
				return uerr
			}
			n, rerr := res.RowsAffected()
			if rerr != nil {
				return rerr
			}
			if n > 0 {
				changed = true
			}
		}
		return nil
	})
	sess.Release()
	if werr != nil {
		return werr
	}
	if changed {
		m.publishFlow(chatID)
	}
	return nil
}

// IsOffstageOutput reports whether a stage output is the OFFSTAGE directive.
func IsOffstageOutput(text string) bool {
	return strings.EqualFold(strings.TrimSpace(text), OffstageOutput)
}

func clonePartyDeep(p Party) Party {
	cp := p
	if p.Members != nil {
		cp.Members = make([]Member, len(p.Members))
		for i, m := range p.Members {
			mc := m
			mc.Triggers = vals.CloneSlice(m.Triggers)
			mc.Toggles = vals.CloneMap(m.Toggles)
			mc.ToggleState = vals.CloneMap(m.ToggleState)
			mc.Overrides = vals.CloneMap(m.Overrides)
			cp.Members[i] = mc
		}
	}
	return cp
}

// ApplyOffstage returns a deep-copied party with the named member's presence
// cleared and whether a member matched. It is pure; the caller persists the cleared
// presence through SetPresent(ctx, chatID, memberID, false).
func ApplyOffstage(p Party, memberID string) (Party, bool) {
	cp := clonePartyDeep(p)
	memberID = strings.TrimSpace(memberID)
	if memberID == "" || memberID == UserMemberID {
		return cp, false
	}
	for i := range cp.Members {
		if cp.Members[i].ID == memberID {
			cp.Members[i].Present = false
			return cp, true
		}
	}
	return cp, false
}
