package party

import (
	"context"
	"errors"
	"maps"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// ConnectionRefsTx returns the trimmed non-empty profile connection ids
// referenced by stored party state in the caller's transaction: each member's
// connection_id plus the response/generation connection override keys, deduped
// in roster order. The fixed user row is included when it carries fields or
// overrides. Malformed non-string override values are skipped; it never opens
// a chat session.
func (m *Manager) ConnectionRefsTx(ctx context.Context, tx storage.Tx) ([]string, error) {
	if m == nil {
		return nil, apperr.Internal(errors.New("party: nil manager"))
	}
	if tx == nil {
		return nil, apperr.Internal(errors.New("party: nil transaction"))
	}
	lp, err := m.loadPartyTx(ctx, tx)
	if err != nil {
		return nil, err
	}
	out := []string{}
	seen := make(map[string]bool)
	add := func(raw string) {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		out = append(out, id)
	}
	collect := func(sm storedMember) {
		add(sm.Member.ConnectionID)
		for _, key := range connectionOverrideKeys {
			raw, ok := sm.Member.Overrides[key]
			if !ok {
				continue
			}
			id, ok := raw.(string)
			if !ok {
				continue
			}
			add(id)
		}
	}
	if lp.UserRow != nil {
		collect(*lp.UserRow)
	}
	for _, sm := range lp.NPCs {
		collect(sm)
	}
	return out, nil
}

// ReplaceConnectionTx puts connection to wherever a stored member names from,
// in the caller's transaction, and reports whether any did. The caller
// announces the change with PublishChanged once it is committed.
func (m *Manager) ReplaceConnectionTx(ctx context.Context, tx storage.Tx, from, to string) (bool, error) {
	lp, err := m.loadPartyTx(ctx, tx)
	if err != nil {
		return false, err
	}
	now := m.nowMs()
	changed := false
	for _, sm := range lp.NPCs {
		mem, touched := sm.Member, false
		if strings.TrimSpace(mem.ConnectionID) == from {
			mem.ConnectionID, touched = to, true
		}
		mem.Overrides = maps.Clone(mem.Overrides)
		for _, key := range connectionOverrideKeys {
			if id, ok := mem.Overrides[key].(string); ok && strings.TrimSpace(id) == from {
				mem.Overrides[key], touched = to, true
			}
		}
		if !touched {
			continue
		}
		_, _, _, overrides, err := encodeMemberJSON(mem)
		if err != nil {
			return false, err
		}
		if _, err := tx.Exec(ctx,
			`UPDATE party_member SET connection_id = ?, overrides_json = ?, updated_at = ?, revision = revision + 1
			 WHERE member_id = ? AND is_user = 0`, mem.ConnectionID, overrides, now, mem.ID); err != nil {
			return false, err
		}
		changed = true
	}
	if changed {
		_, err = tx.Exec(ctx, `UPDATE party_state SET updated_at = ?, revision = revision + 1 WHERE id = 1`, now)
	}
	return changed, err
}

// PublishChanged announces a roster change another owner committed.
func (m *Manager) PublishChanged(chatID string) { m.publishParty(chatID) }
