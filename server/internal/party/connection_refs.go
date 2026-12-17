package party

import (
	"context"
	"errors"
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
