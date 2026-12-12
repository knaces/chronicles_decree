package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/scroll"
)

// Setting keys for per-chat toggles (JSON {name: bool}).
const (
	SettingToggles           = chatsettings.TogglesInstructions
	SettingPostToggles       = chatsettings.TogglesPostInstructions
	SettingPromptbookToggles = chatsettings.TogglesPromptbook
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
	// PromptbookRefs attaches named promptbook entries to this chat.
	// Nil = untouched; an empty array clears the chat-scoped list.
	PromptbookRefs []string `json:"promptbook_refs,omitempty"`
	// Party replaces the chat-level override object (nil = untouched).
	Party *PartySettingsPatch `json:"party,omitempty"`
	// Image replaces the chat-level image override (nil = untouched).
	Image *ImageSettingsPatch `json:"image,omitempty"`
	// History replaces the chat-level history override (nil = untouched).
	History *HistorySettingsPatch `json:"history,omitempty"`
	// Context replaces the chat-level window budget override.
	Context *ContextSettingsPatch `json:"context,omitempty"`
	// Compressor replaces the chat-level compression override.
	Compressor *CompressorSettingsPatch `json:"compressor,omitempty"`
	// Actions replaces the chat-level action toggles (nil = untouched).
	Actions map[string]bool `json:"actions,omitempty"`
	// RegexDisabled replaces the chat-scoped disabled rule ids (nil =
	// untouched; an empty array re-enables every rule).
	RegexDisabled []string `json:"regex_disabled,omitempty"`
	// Name renames the chat (trimmed; empty is rejected).
	Name *string `json:"name,omitempty"`
}

// UpdateSettings applies a settings patch: the complete patch is validated
// before any destructive preparation (greeting delete, group commit, queue
// clear), and the settings keys are written together in one transaction.
func (m *Manager) UpdateSettings(ctx context.Context, chatID int64, patch SettingsPatch) (SessionInfo, error) {
	unlock := m.lockChat(chatID)
	err := m.applySettingsLocked(ctx, chatID, patch)
	unlock()
	if err != nil {
		return SessionInfo{}, err
	}
	// This patch seals the turn below, so a pending debounced selection write
	// must land first; otherwise the drop discards the selected text.
	if err := m.FlushSelections(ctx, chatID); err != nil {
		return SessionInfo{}, err
	}
	// Settings can append or rewrite the greeting tail; derive the next
	// snapshot from history instead of a stale live frontier.
	m.turns.DropTurn(chatID)
	if turns, err := m.store.ListChatTurns(ctx, chatID); err == nil && len(turns) > 0 {
		last := turns[len(turns)-1]
		if last.Origin == "greeting" {
			m.turns.UpdateCommittedText(chatID, "greeting", last.ID, last.Text,
				summaryText(last.Summary), last.Meta, last.Meta.Prompt)
		}
		m.turns.PublishHistoryPatch(chatID, last)
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeSettings})
	return m.SessionInfo(ctx, chatID)
}

// applySettingsLocked validates and writes a settings patch. The caller
// holds the chat mutation lock.
func (m *Manager) applySettingsLocked(ctx context.Context, chatID int64, patch SettingsPatch) error {
	// Validate the whole patch before any destructive preparation. A rejected
	// PATCH must not rewrite the greeting or cancel queued work.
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
	scenarioChanged := false
	if patch.Scenario != nil {
		name := strings.TrimSpace(*patch.Scenario)
		scenarioChanged = name != settings[SettingScenario]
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
		// also supplies an explicit index below. A same-value save keeps
		// the selection and the greeting untouched.
		if scenarioChanged && patch.GreetingIndex == nil {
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
		raw, err := encodeToggles(card.ClampToggles(patch.Instructions))
		if err != nil {
			return err
		}
		values[SettingToggles] = raw
	}
	if patch.PostInstructions != nil {
		raw, err := encodeToggles(card.ClampToggles(patch.PostInstructions))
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
		raw, err := json.Marshal(refs.Normalize(patch.LorebookRefs))
		if err != nil {
			return fmt.Errorf("chat: lorebook refs: %w", err)
		}
		values[SettingLorebookRefs] = string(raw)
	}
	if patch.PromptbookRefs != nil {
		raw, err := json.Marshal(refs.Normalize(patch.PromptbookRefs))
		if err != nil {
			return fmt.Errorf("chat: promptbook refs: %w", err)
		}
		values[SettingPromptbookRefs] = string(raw)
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
		if patch.Party.UniverseGeneration != nil && patch.Party.UniverseGeneration.Party != nil {
			if id := patch.Party.UniverseGeneration.Party.ConnectionID; id != nil && *id > 0 {
				if err := m.validateChatConnection(ctx, *id); err != nil {
					return err
				}
			}
		}
		raw, err := chatsettings.MergeJSON(settings[SettingParty], patch.Party, patch.Party.Clear)
		if err != nil {
			return err
		}
		values[SettingParty] = raw
	}
	if patch.Image != nil {
		raw, err := m.buildImageSettingsPatch(ctx, chatID, patch.Image)
		if err != nil {
			return err
		}
		values[SettingImage] = raw
	}
	if patch.History != nil {
		raw, err := m.buildHistorySettingsPatch(ctx, chatID, patch.History)
		if err != nil {
			return err
		}
		values[SettingHistory] = raw
	}
	if patch.Context != nil {
		if err := patch.Context.validate(); err != nil {
			return err
		}
		raw, err := chatsettings.MergeJSON(settings[chatsettings.Context],
			patch.Context, patch.Context.Clear)
		if err != nil {
			return err
		}
		values[chatsettings.Context] = raw
	}
	if patch.Compressor != nil {
		if err := patch.Compressor.validate(); err != nil {
			return err
		}
		raw, err := chatsettings.MergeJSON(settings[chatsettings.Compressor],
			patch.Compressor, patch.Compressor.Clear)
		if err != nil {
			return err
		}
		values[chatsettings.Compressor] = raw
	}
	if patch.Actions != nil {
		raw, err := encodeToggles(patch.Actions)
		if err != nil {
			return err
		}
		values[chatsettings.Actions] = raw
	}
	if patch.RegexDisabled != nil {
		ids := make([]string, 0, len(patch.RegexDisabled))
		seen := make(map[string]bool, len(patch.RegexDisabled))
		for _, id := range patch.RegexDisabled {
			id = strings.TrimSpace(id)
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			ids = append(ids, id)
		}
		raw, err := json.Marshal(ids)
		if err != nil {
			return err
		}
		values[chatsettings.RegexDisabled] = string(raw)
	}
	if patch.Name != nil {
		name := strings.TrimSpace(*patch.Name)
		if name == "" {
			return fmt.Errorf("%w: chat name cannot be empty", apperr.ErrValidation)
		}
		if len([]rune(name)) > 120 {
			return fmt.Errorf("%w: chat name is too long", apperr.ErrValidation)
		}
		values[chatsettings.Name] = name
	}

	// Validation is complete. Only now cancel queued work for the old
	// settings context.
	m.ClearQueued(chatID)

	// Everything validated; commit all keys together.
	if err := m.store.SetUniverseSettings(ctx, chatID, values); err != nil {
		return err
	}
	if scenarioChanged {
		// A new scenario rewrites an empty/tail opening or appends its opener
		// to a story already in progress; existing story turns are untouched.
		if err := m.appendScenarioGreetingLocked(ctx, chatID); err != nil {
			return err
		}
	}
	if !scenarioChanged && patch.GreetingIndex != nil {
		updated, changed, err := m.syncGreetingTurnLocked(ctx, chatID)
		if err != nil {
			return err
		}
		if changed {
			// The greeting row keeps its id/position; publish the new text so
			// an open current-turn panel updates without a full snapshot.
			m.turns.UpdateCommittedText(chatID, "greeting", updated.ID, updated.Text,
				summaryText(updated.Summary), updated.Meta, updated.Meta.Prompt)
			m.turns.PublishHistoryPatch(chatID, updated)
		}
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
