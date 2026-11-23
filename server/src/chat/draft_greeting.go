package chat

import (
	"context"
	"strconv"
	"strings"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
	"chronicles-decree/server/src/storage"
)

// ensureGreetingDraft seeds the one-slot greeting group.
func (m *Manager) ensureGreetingDraft(ctx context.Context, chatID int64, settings map[string]string) error {
	if err := m.loadDrafts(ctx, chatID); err != nil {
		return err
	}
	m.draftMu.Lock()
	for _, d := range m.drafts[chatID] {
		if d.groupID == greetingGroupID {
			m.draftMu.Unlock()
			return nil
		}
	}
	m.draftMu.Unlock()
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return err
	}
	if len(turns) > 0 {
		return nil
	}
	variants, idx, ok := m.greetingVariantsForDraft(ctx, chatID, settings)
	if !ok {
		return nil
	}
	if err := m.createTurnGroupLocked(ctx, chatID, greetingGroupID, 0, "transient"); err != nil {
		return err
	}
	d := DraftState{
		DraftKey: greetingGroupID, GroupID: greetingGroupID, Slot: "greeting",
		Kind: "greeting", OwnerKind: "greeting", TargetKind: "user",
		Variants: variantTexts(variants), Index: idx, Dirty: true,
		CanRegenerate: false, Position: 1000,
		Meta: storage.TurnMeta{
			GroupID: greetingGroupID, Slot: "greeting", Phase: "greeting",
			OwnerKind: "greeting", TargetKind: "user", Source: "injected", System: true,
		},
	}
	_, err = m.createDraftLocked(ctx, chatID, d)
	return err
}

func variantTexts(v []Variant) []string {
	out := make([]string, len(v))
	for i := range v {
		out[i] = v[i].Text
	}
	return out
}

func (m *Manager) greetingVariantsForDraft(ctx context.Context, chatID int64, settings map[string]string) ([]Variant, int, bool) {
	scenarioName := settings[SettingScenario]
	if m.universes == nil {
		return nil, 0, false
	}
	if scenarioName == "" {
		// No scenario: seed one blank, editable opening so the user can
		// write their own first greeting. It is skipped on commit if left
		// empty.
		return []Variant{{Text: ""}}, 0, true
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil, 0, false
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil, 0, false
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || len(sc.FirstMessages) == 0 {
		return nil, 0, false
	}
	if idx >= len(sc.FirstMessages) {
		idx = 0
	}
	return m.greetingVariants(ctx, chatID, card.Name, sc.FirstMessages), idx, true
}

// greetingVariants expands every scenario first message with the chat macros, so
// a draft carousel and a committed append render the same text.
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

// appendScenarioGreetingLocked writes the active scenario's selected greeting
// as a committed assistant turn at the tail. A scenario switch never edits
// existing story turns; an empty log goes through the greeting draft instead.
// When the newest turn is already a greeting (another switch before the user
// writes), that opening is replaced instead of stacking a second greeting.
// The caller holds the chat lock and notifies the Scroll after the settings
// write.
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
			// The current opening holds no user content, so replacing it does
			// not rewrite history.
			if last.Text != text {
				if err := m.store.EditChatTurnText(ctx, chatID, last.ID, text); err != nil {
					return err
				}
			}
			return m.store.TouchActivity(ctx, chatID)
		}
	}
	meta := storage.TurnMeta{
		GroupID: greetingGroupID, Slot: "greeting", Phase: "greeting",
		OwnerKind: "greeting", TargetKind: "user", Source: "injected", System: true,
	}
	if _, err := m.store.AppendChatTurnMeta(ctx, chatID, "assistant", nil, text, "", "greeting", meta); err != nil {
		return err
	}
	return m.store.TouchActivity(ctx, chatID)
}

// deleteGreetingDraftLocked clears the greeting group before a scenario
// switch. The caller holds the chat lock.
func (m *Manager) deleteGreetingDraftLocked(ctx context.Context, chatID int64) error {
	_ = m.loadDrafts(ctx, chatID)
	if err := m.store.DeleteTurnGroup(ctx, chatID, greetingGroupID); err != nil {
		return err
	}
	m.dropDraftCache(chatID, greetingGroupID)
	m.disarmGroupTimer(chatID, greetingGroupID)
	return nil
}

// EnsureGreetingGroup is the public greeting seed entry point.
func (m *Manager) EnsureGreetingGroup(ctx context.Context, chatID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	return m.ensureGreetingGroupLocked(ctx, chatID)
}

// ensureGreetingGroupLocked seeds the greeting draft; the caller holds the
// chat lock.
func (m *Manager) ensureGreetingGroupLocked(ctx context.Context, chatID int64) error {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	return m.ensureGreetingDraft(ctx, chatID, settings)
}
