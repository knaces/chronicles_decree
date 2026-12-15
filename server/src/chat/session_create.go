package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/refs"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
)

// CreateSessionOpts is the session creation request.
type CreateSessionOpts struct {
	// UniverseName is required; the card this session hangs off.
	UniverseName string
	// ScenarioName selects the single-active scenario. Empty = none.
	ScenarioName string
	// GreetingIndex selects the scenario's first_message (0-based).
	// Ignored when no scenario. -1 = none (empty log, no autofill).
	GreetingIndex int
	// ConnectionID is the chat connection (api system). 0 = unset.
	ConnectionID int64
	// Promptbook lists extra promptbook entry names attached to this
	// chat (chat-scoped refs, after universe/profile refs). Missing
	// entries are tolerated and skipped at rebuild time.
	Promptbook []string
	// Name is the chat title (defaults to the scenario, else the universe).
	Name string
}

// CreateSession creates a Chat_[ID].db from a universe card: stamps
// the universe reference, selected scenario, greeting index, and
// connection id into universe_settings, writes party row 0 (the
// original user), and links a new scroll engine for the session.
func (m *Manager) CreateSession(ctx context.Context, opts CreateSessionOpts) (SessionInfo, error) {
	if strings.TrimSpace(opts.UniverseName) == "" {
		return SessionInfo{}, fmt.Errorf("%w: universe name is required", apperr.ErrValidation)
	}
	if opts.ConnectionID < 0 {
		return SessionInfo{}, fmt.Errorf("%w: connection id must be >= 0", apperr.ErrValidation)
	}
	if opts.ConnectionID > 0 {
		if m.apis == nil {
			return SessionInfo{}, fmt.Errorf("chat: api manager not wired")
		}
		if _, err := m.chatConnectionAllowed(ctx, opts.ConnectionID); err != nil {
			return SessionInfo{}, err
		}
	}
	card, ok := m.universes.Get(opts.UniverseName)
	if !ok {
		return SessionInfo{}, fmt.Errorf("%w: universe %q not found", apperr.ErrValidation, opts.UniverseName)
	}

	// Scenario + greeting validation (single-select).
	scenarioName := ""
	greetingIdx := -1
	if opts.ScenarioName != "" {
		sc, ok := card.Scenario(opts.ScenarioName)
		if !ok {
			return SessionInfo{}, fmt.Errorf("%w: universe %q has no scenario %q",
				apperr.ErrValidation, opts.UniverseName, opts.ScenarioName)
		}
		scenarioName = sc.Name
		if opts.GreetingIndex >= 0 {
			if opts.GreetingIndex >= len(sc.FirstMessages) {
				return SessionInfo{}, fmt.Errorf(
					"%w: greeting index %d out of range (scenario %q has %d)",
					apperr.ErrValidation, opts.GreetingIndex, sc.Name, len(sc.FirstMessages))
			}
			greetingIdx = opts.GreetingIndex
		}
	}

	id, err := m.store.CreateChat(ctx)
	if err != nil {
		return SessionInfo{}, err
	}
	cleanup := func() {
		_ = m.store.DeleteChat(context.Background(), id)
		if m.media != nil {
			_ = m.media.DeleteChat("images", id)
		}
	}
	now := m.now().Unix()
	name := strings.TrimSpace(opts.Name)
	if name == "" {
		name = universe.ScenarioLabel(scenarioName)
	}
	if name == "" {
		name = identity.DisplayName(opts.UniverseName)
	}
	settings := map[string]string{
		SettingUniverse:             opts.UniverseName,
		SettingScenario:             scenarioName,
		SettingGreeting:             strconv.Itoa(greetingIdx),
		SettingConnection:           strconv.FormatInt(opts.ConnectionID, 10),
		SettingCreated:              strconv.FormatInt(now, 10),
		storage.SettingLastActivity: strconv.FormatInt(now, 10),
		chatsettings.Name:           name,
	}
	promptRefs := refs.Normalize(opts.Promptbook)
	if len(promptRefs) > 0 {
		if raw, err := json.Marshal(promptRefs); err == nil {
			settings[SettingPromptbookRefs] = string(raw)
		}
	}
	// Row 0 is the original user; user default characters become party
	// members (universe cards are never auto-seeded; they are imported or
	// activated explicitly). Settings and roster commit in one transaction.
	seeded, err := m.seedPartyRoster(ctx)
	if err != nil {
		cleanup()
		return SessionInfo{}, err
	}
	roster := []storage.PartyMember{{ID: 0, Persona: 0}}
	if err := m.store.InitChatSession(ctx, id, settings, roster, seeded,
		m.greetingSeedFromSettings(ctx, id, settings)); err != nil {
		cleanup()
		return SessionInfo{}, err
	}

	// Link the new session to its scroll engine. Session creation is not a
	// rebuild trigger: InitChatSession already wrote the greeting row (if
	// any), and the engine picks it up on the first pull.
	if m.scroll != nil {
		if err := m.scroll.Open(id); err != nil {
			cleanup()
			return SessionInfo{}, fmt.Errorf("chat: link scroll engine: %w", err)
		}
	}

	info := SessionInfo{
		ID: id, Name: name, UniverseName: opts.UniverseName, ScenarioName: scenarioName,
		ConnectionID: opts.ConnectionID, CreatedAt: now, LastActivity: now,
		PromptbookRefs: promptRefs,
	}
	if greetingIdx >= 0 {
		g := greetingIdx
		info.GreetingIndex = &g
	}
	return info, nil
}
