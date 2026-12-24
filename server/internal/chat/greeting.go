package chat

import (
	"context"

	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/storage"
)

// expandGreetingTx expands a scenario greeting's macros for its chat row. The
// settings snapshot keeps the authored text, so selecting the greeting again
// expands it with the names current at that time. Names that are not available
// leave their macro literal.
func (m *Manager) expandGreetingTx(ctx context.Context, tx storage.Tx, text, universe string) (string, error) {
	names := macros.Context{Universe: universe, Self: universe}
	if m.hooks.GreetingRoster != nil {
		roster, err := m.hooks.GreetingRoster(ctx, tx)
		if err != nil {
			return "", err
		}
		names.User = promptUserDisplayName(roster, nil)
		for i, member := range roster.Members {
			names.Roster = append(names.Roster, member.Name)
			if i == 0 && member.IsUser {
				names.HasUser = true
			}
		}
	}
	return macros.Expand(text, names), nil
}
