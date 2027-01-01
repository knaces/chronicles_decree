package chat

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/scroll"
)

// RenameScenarios gives the chat the new name of its scenario, if it plays one
// of universeID that renamed (old name to new) lists. Its greetings and messages
// stay: the scenario is the same one. It reports whether the chat changed.
func (m *Manager) RenameScenarios(ctx context.Context, chatID, universeID string, renamed map[string]string) (bool, error) {
	changed, err := m.rewriteSettings(ctx, chatID, func(values map[string]any) (bool, error) {
		if effectiveStringSetting(values, SettingUniverseID) != universeID {
			return false, nil
		}
		old := effectiveStringSetting(values, SettingScenario)
		next := strings.TrimSpace(renamed[old])
		if old == "" || next == "" || next == old {
			return false, nil
		}
		values[SettingScenario] = next
		return true, nil
	}, nil)
	if changed {
		m.publish(scroll.Change{ChatID: chatID, Kind: scroll.ChangeSettings})
	}
	return changed, err
}
