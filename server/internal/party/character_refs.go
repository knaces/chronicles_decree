package party

import (
	"context"
	"errors"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/storage"
)

// CharacterRefsTx returns the trimmed non-empty profile character ids
// referenced by stored party state in the caller's transaction: the user row
// and every roster member character_id, deduped in roster order. A missing
// party state row yields no references. It never opens a chat session.
func (m *Manager) CharacterRefsTx(ctx context.Context, tx storage.Tx) ([]string, error) {
	if m == nil {
		return nil, apperr.Internal(errors.New("party: nil manager"))
	}
	if tx == nil {
		return nil, apperr.Internal(errors.New("party: nil transaction"))
	}
	lp, err := m.loadPartyTx(ctx, tx)
	if err != nil {
		if apperr.Is(err, apperr.CodeNotFound) {
			return []string{}, nil
		}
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
	if lp.UserRow != nil {
		add(lp.UserRow.Member.CharacterID)
	}
	for _, sm := range lp.NPCs {
		add(sm.Member.CharacterID)
	}
	return out, nil
}
