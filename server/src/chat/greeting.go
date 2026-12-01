package chat

import (
	"context"
	"strconv"
	"strings"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/storage"
)

// greetingVariants expands every scenario first message with the chat macros,
// so a seeded greeting and a later rewrite render the same text.
func (m *Manager) greetingVariants(ctx context.Context, chatID int64, universeName string, first []string) []Variant {
	user := m.userDisplayName(ctx, chatID)
	universe := identity.DisplayName(universeName)
	variants := make([]Variant, len(first))
	for i, text := range first {
		text = macros.ExpandUser(text, user)
		text = macros.ExpandUniverse(text, universe)
		text = macros.ExpandSelf(text, universe)
		variants[i] = Variant{Text: text}
	}
	return variants
}

// greetingSeedFromSettings returns the committed opening row for a new chat.
// A blank/absent greeting yields nil so the log starts empty.
func (m *Manager) greetingSeedFromSettings(ctx context.Context, chatID int64, values map[string]string) *storage.ChatTurnSeed {
	scenarioName := values[SettingScenario]
	if scenarioName == "" || m.universes == nil {
		return nil
	}
	idx, err := strconv.Atoi(values[SettingGreeting])
	if err != nil || idx < 0 {
		return nil
	}
	card, ok := m.universes.Get(values[SettingUniverse])
	if !ok {
		return nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || idx >= len(sc.FirstMessages) {
		return nil
	}
	text := strings.TrimSpace(m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text)
	if text == "" {
		return nil
	}
	return &storage.ChatTurnSeed{
		Role: "assistant", Text: text, Origin: "greeting", Position: 1000,
		Meta: storage.TurnMeta{
			Slot: "greeting", Phase: "greeting", OwnerKind: "greeting",
			TargetKind: "user", Source: "injected", System: true,
		},
	}
}

// appendScenarioGreetingLocked writes the active scenario's selected greeting
// as a committed assistant turn at the tail. A scenario switch never edits
// existing story turns; an empty log receives the opening, and a tail greeting
// is replaced instead of stacking a second one. The caller holds the chat
// lock.
func (m *Manager) appendScenarioGreetingLocked(ctx context.Context, chatID int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" || m.universes == nil {
		return nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 {
		return nil
	}
	if idx >= len(sc.FirstMessages) {
		idx = 0
	}
	text := strings.TrimSpace(m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text)
	if text == "" {
		return nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	if n := len(turns); n > 0 {
		last := turns[n-1]
		if last.Origin == "greeting" && last.Role == "assistant" && last.Member == nil {
			if last.Text != text {
				if err := m.store.EditChatTurnText(ctx, chatID, last.ID, text); err != nil {
					return err
				}
			}
			return m.store.TouchActivity(ctx, chatID)
		}
	}
	meta := storage.TurnMeta{
		Slot: "greeting", Phase: "greeting", OwnerKind: "greeting",
		TargetKind: "user", Source: "injected", System: true,
	}
	position := 1000.0
	if len(turns) > 0 {
		position = turns[len(turns)-1].Position + 1000
	}
	if _, err := m.store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, text, "", "greeting", position, meta); err != nil {
		return err
	}
	return m.store.TouchActivity(ctx, chatID)
}
