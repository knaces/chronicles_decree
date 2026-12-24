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

// RefreshGreetingTx runs apply, which changes the roster, and rewrites the
// opening greeting with the new names while it is still the chat's only row
// and still holds the unedited opener. Once a story starts, its rows are
// history and keep the names they were written with.
func (m *Manager) RefreshGreetingTx(ctx context.Context, tx storage.Tx, apply func() error) error {
	rows, err := m.listAllRowsTx(ctx, tx)
	if err != nil {
		return err
	}
	if len(rows) != 1 || rows[0].Origin != "greeting" {
		return apply()
	}
	row := rows[0]
	stored, err := readSettingsRowTx(ctx, tx)
	if err != nil {
		return err
	}
	settings, err := settingsFromRow(stored)
	if err != nil {
		return err
	}
	typed, err := m.typedSettingsFromValues(settings.Values)
	if err != nil {
		return err
	}
	greetings, index := effectiveGreetings(typed)
	if index < 0 || index >= len(greetings) {
		return apply()
	}
	before, err := m.expandGreetingTx(ctx, tx, greetings[index], row.Author)
	if err != nil {
		return err
	}
	if err := apply(); err != nil {
		return err
	}
	after, err := m.expandGreetingTx(ctx, tx, greetings[index], row.Author)
	if err != nil || row.Text != before || after == before {
		return err
	}
	_, err = m.editRowTx(ctx, tx, row.ID, row.Revision, after, m.nowMs())
	return err
}
