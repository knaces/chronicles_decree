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
// is replaced instead of stacking a second one. appended reports whether a new
// row was written (true) or the tail greeting was rewritten in place (false).
// The caller holds the chat lock.
func (m *Manager) appendScenarioGreetingLocked(ctx context.Context, chatID int64) (storage.ChatTurn, bool, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, false, err
	}
	write, ok, err := m.resolveScenarioGreetingLocked(ctx, chatID, settings)
	if err != nil || !ok {
		return storage.ChatTurn{}, false, err
	}
	if write.Replace {
		if write.Row.Text != write.Text {
			if err := m.store.EditChatTurnText(ctx, chatID, write.Row.ID, write.Text); err != nil {
				return storage.ChatTurn{}, false, err
			}
		}
		row, err := m.store.ChatTurnByID(ctx, chatID, write.Row.ID)
		if err != nil {
			return storage.ChatTurn{}, false, err
		}
		if err := m.store.TouchActivity(ctx, chatID); err != nil {
			return storage.ChatTurn{}, false, err
		}
		return row, false, nil
	}
	meta := storage.TurnMeta{
		Slot: "greeting", Phase: "greeting", OwnerKind: "greeting",
		TargetKind: "user", Source: "injected", System: true,
	}
	row, err := m.store.AppendChatTurnAtMeta(ctx, chatID, "assistant", nil, write.Text, "", "greeting", write.Position, meta)
	if err != nil {
		return storage.ChatTurn{}, false, err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return storage.ChatTurn{}, false, err
	}
	return row, true, nil
}

// greetingWrite is a resolved scenario greeting mutation: the rendered text,
// the position it occupies (or will occupy), and whether it rewrites the tail
// greeting in place.
type greetingWrite struct {
	Text     string
	Position float64
	Replace  bool
	Row      storage.ChatTurn
}

// resolveScenarioGreetingLocked resolves the scenario change's greeting write
// without touching storage. ok=false when the settings name no greeting to
// write. It is the one target resolver shared by the write and the live guard.
func (m *Manager) resolveScenarioGreetingLocked(ctx context.Context, chatID int64, settings map[string]string) (greetingWrite, bool, error) {
	scenarioName := settings[SettingScenario]
	if scenarioName == "" || m.universes == nil {
		return greetingWrite{}, false, nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return greetingWrite{}, false, nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return greetingWrite{}, false, nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 {
		return greetingWrite{}, false, nil
	}
	if idx >= len(sc.FirstMessages) {
		idx = 0
	}
	text := strings.TrimSpace(m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text)
	if text == "" {
		return greetingWrite{}, false, nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return greetingWrite{}, false, err
	}
	write := greetingWrite{Text: text, Position: 1000}
	if n := len(turns); n > 0 {
		last := turns[n-1]
		if isTailGreeting(last) {
			write.Replace = true
			write.Row = last
			write.Position = last.Position
		} else {
			write.Position = last.Position + 1000
		}
	}
	return write, true, nil
}

// resolveGreetingRewriteLocked resolves a greeting-index rewrite: the newest
// greeting row and the selected text. changed=false when no eligible row exists
// or the row already holds the text. It is shared by the rewrite and the live
// guard so they target the same row.
func (m *Manager) resolveGreetingRewriteLocked(ctx context.Context, chatID int64, settings map[string]string) (storage.ChatTurn, string, bool, error) {
	scenarioName := settings[SettingScenario]
	if scenarioName == "" || m.universes == nil {
		return storage.ChatTurn{}, "", false, nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return storage.ChatTurn{}, "", false, nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return storage.ChatTurn{}, "", false, nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 || idx >= len(sc.FirstMessages) {
		return storage.ChatTurn{}, "", false, nil
	}
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, "", false, err
	}
	target, ok := newestGreeting(turns)
	if !ok {
		return storage.ChatTurn{}, "", false, nil
	}
	text := m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages)[idx].Text
	if target.Text == text {
		return target, text, false, nil
	}
	return target, text, true, nil
}

// isTailGreeting reports whether a row is the assistant greeting a scenario
// switch may rewrite in place.
func isTailGreeting(t storage.ChatTurn) bool {
	return t.Origin == "greeting" && t.Role == "assistant" && t.Member == nil
}

// newestGreeting returns the newest greeting row a variant rewrite may target:
// an assistant row not attributed to a member. A newer ineligible greeting
// blocks the rewrite so older sealed greetings stay untouched.
func newestGreeting(turns []storage.ChatTurn) (storage.ChatTurn, bool) {
	for i := len(turns) - 1; i >= 0; i-- {
		if turns[i].Origin != "greeting" {
			continue
		}
		row := turns[i]
		return row, row.Role == "assistant" && row.Member == nil
	}
	return storage.ChatTurn{}, false
}
