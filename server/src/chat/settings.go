package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/scroll"
)

// Setting keys for per-chat toggles (JSON {name: bool}).
const (
	SettingToggles           = "toggles.instructions"
	SettingPostToggles       = "toggles.post_instructions"
	SettingPromptbookToggles = "toggles.promptbook"
)

// SettingsPatch is the PATCH /chats/{id} payload. Nil fields are left
// untouched; present maps replace the whole toggle set.
type SettingsPatch struct {
	// Scenario is the selected single-active scenario ("" clears it).
	Scenario *string `json:"scenario"`
	// GreetingIndex selects the scenario's first_message (0-based; -1 = none).
	GreetingIndex *int `json:"greeting_index"`
	// ConnectionID switches the chat connection (0 clears it).
	ConnectionID *int64 `json:"connection_id"`
	// Instructions / PostInstructions / Promptbook are name -> enabled
	// overrides. Promptbook entries default to on when referenced.
	Instructions     map[string]bool `json:"instructions"`
	PostInstructions map[string]bool `json:"post_instructions"`
	Promptbook       map[string]bool `json:"promptbook"`
	// LorebookRefs attaches named user lorebooks to this chat. Nil =
	// untouched; an empty array clears the attachment list.
	LorebookRefs []string `json:"lorebook_refs,omitempty"`
	// Party replaces the chat-level override object (nil = untouched).
	Party *PartySettingsPatch `json:"party,omitempty"`
	// Image replaces the chat-level image override (nil = untouched).
	Image *ImageSettingsPatch `json:"image,omitempty"`
}

// ParseToggles decodes a stored toggle map (tolerates empty/garbage).
func ParseToggles(raw string) map[string]bool {
	out := map[string]bool{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	return out
}

// UpdateSettings applies a settings patch atomically: the scenario,
// greeting, connection, toggles, party, and image keys are validated
// first and written in one transaction.
func (m *Manager) UpdateSettings(ctx context.Context, chatID int64, patch SettingsPatch) (SessionInfo, error) {
	unlock := m.lockChat(chatID)
	err := m.applySettingsLocked(ctx, chatID, patch)
	unlock()
	if err != nil {
		return SessionInfo{}, err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})
	return m.SessionInfo(ctx, chatID)
}

// applySettingsLocked validates and writes a settings patch. The caller
// holds the chat mutation lock.
func (m *Manager) applySettingsLocked(ctx context.Context, chatID int64, patch SettingsPatch) error {
	if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
		return err
	}
	// Context is changing; drop queued work before it starts streaming
	// against the old settings.
	m.ClearQueued(chatID)
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return err
	}
	universeName := settings[SettingUniverse]
	if universeName == "" {
		return fmt.Errorf("chat: session %d has no universe stamp", chatID)
	}
	card, ok := m.universes.Get(universeName)
	if !ok {
		return fmt.Errorf("%w: universe %q not found", apperr.ErrValidation, universeName)
	}

	values := map[string]string{}
	if patch.Scenario != nil {
		name := strings.TrimSpace(*patch.Scenario)
		if name != "" {
			if _, ok := card.Scenario(name); !ok {
				return fmt.Errorf("%w: universe %q has no scenario %q",
					apperr.ErrValidation, universeName, name)
			}
		}
		values[SettingScenario] = name
		settings[SettingScenario] = name
		// A scenario switch invalidates the old greeting selection. Pick
		// the new scenario's first greeting (or none) unless the caller
		// also supplies an explicit index below.
		if patch.GreetingIndex == nil {
			reset := -1
			if name != "" {
				if sc, ok := card.Scenario(name); ok && len(sc.FirstMessages) > 0 {
					reset = 0
				}
			}
			values[SettingGreeting] = strconv.Itoa(reset)
			settings[SettingGreeting] = strconv.Itoa(reset)
		}
	}
	if patch.GreetingIndex != nil {
		idx := *patch.GreetingIndex
		scenarioName := strings.TrimSpace(settings[SettingScenario])
		if idx >= 0 {
			if scenarioName == "" {
				return fmt.Errorf("%w: greeting requires a scenario", apperr.ErrValidation)
			}
			sc, ok := card.Scenario(scenarioName)
			if !ok {
				return fmt.Errorf("%w: universe %q has no scenario %q",
					apperr.ErrValidation, universeName, scenarioName)
			}
			if idx >= len(sc.FirstMessages) {
				return fmt.Errorf("%w: greeting index %d out of range", apperr.ErrValidation, idx)
			}
		}
		values[SettingGreeting] = strconv.Itoa(idx)
	}
	if patch.ConnectionID != nil {
		connID := *patch.ConnectionID
		if connID < 0 {
			return fmt.Errorf("%w: connection id must be >= 0", apperr.ErrValidation)
		}
		if connID > 0 {
			if err := m.validateChatConnection(ctx, connID); err != nil {
				return err
			}
		}
		values[SettingConnection] = strconv.FormatInt(connID, 10)
	}
	if patch.Instructions != nil {
		raw, err := encodeToggles(patch.Instructions)
		if err != nil {
			return err
		}
		values[SettingToggles] = raw
	}
	if patch.PostInstructions != nil {
		raw, err := encodeToggles(patch.PostInstructions)
		if err != nil {
			return err
		}
		values[SettingPostToggles] = raw
	}
	if patch.Promptbook != nil {
		raw, err := encodeToggles(patch.Promptbook)
		if err != nil {
			return err
		}
		values[SettingPromptbookToggles] = raw
	}
	if patch.LorebookRefs != nil {
		raw, err := json.Marshal(normalizeRefs(patch.LorebookRefs))
		if err != nil {
			return fmt.Errorf("chat: lorebook refs: %w", err)
		}
		values[SettingLorebookRefs] = string(raw)
	}
	if patch.Party != nil {
		eff, err := m.EffectivePartySettings(ctx, chatID)
		if err != nil {
			return err
		}
		if err := eff.Apply(patch.Party).Validate(); err != nil {
			return err
		}
		if id := patch.Party.PartyResponseConnectionID; id != nil && *id > 0 {
			if err := m.validateChatConnection(ctx, *id); err != nil {
				return err
			}
		}
		if id := patch.Party.PartyGenerationConnectionID; id != nil && *id > 0 {
			if err := m.validateChatConnection(ctx, *id); err != nil {
				return err
			}
		}
		b, err := json.Marshal(patch.Party)
		if err != nil {
			return fmt.Errorf("chat: party settings: %w", err)
		}
		values[SettingParty] = string(b)
	}
	if patch.Image != nil {
		raw, err := m.buildImageSettingsPatch(ctx, chatID, patch.Image)
		if err != nil {
			return err
		}
		values[SettingImage] = raw
	}

	// Everything validated; commit all keys together.
	if err := m.store.SetUniverseSettings(ctx, chatID, values); err != nil {
		return err
	}
	return nil
}

func encodeToggles(toggles map[string]bool) (string, error) {
	b, err := json.Marshal(toggles)
	if err != nil {
		return "", fmt.Errorf("chat: encode toggles: %w", err)
	}
	return string(b), nil
}

// validateChatConnection checks that an explicit connection reference
// exists and is chat-capable.
func (m *Manager) validateChatConnection(ctx context.Context, connID int64) error {
	if connID < 1 {
		return nil
	}
	if m.apis == nil {
		return fmt.Errorf("chat: api manager not wired")
	}
	_, err := m.chatConnectionAllowed(ctx, connID)
	return err
}

// clearSwipe discards pending swipe state without committing.
func (m *Manager) clearSwipe(chatID int64) {
	m.swipeMu.Lock()
	defer m.swipeMu.Unlock()
	if states, ok := m.swipes[chatID]; ok {
		for _, st := range states {
			if st.timer != nil {
				st.timer.Stop()
			}
		}
		delete(m.swipes, chatID)
	}
}
