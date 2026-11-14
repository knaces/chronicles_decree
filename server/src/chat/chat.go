// Package chat owns the chat/session manager: chatlog, sessions, and
// party membership.
//
// Contract (raw-data ownership):
//   - Chat WRITES raw rows: chatlog (role/member/text/summary),
//     settings, and party. The summary is the <preplan> extraction
//     result stored on the row at save time.
//   - Chat NEVER writes compressed_text or summaries recalculation;
//     the background compressor owns compressed_text (its queue is
//     compressed=0).
//   - The Scroll engine is read-only: it pulls rows itself. Chat only
//     (1) links a new session to an engine via Scroll.Open,
//     (2) pulls the context window via Scroll.ContextWindow,
//     (3) notifies changes via Scroll.Notify after persisting them.
package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/universe"
	"chronicles-decree/server/src/user"
)

// Scroll is the chat↔scroll boundary: exactly three calls.
type Scroll interface {
	// Open links a new session to a scroll engine.
	Open(chatID int64) error
	// ContextWindow pulls the stitched payload (chat proxies).
	ContextWindow(ctx context.Context, chatID int64) (scroll.Payload, error)
	// Notify reports a persisted change. The engine decides what to
	// do on its next pull.
	Notify(chatID int64, change scroll.Change)
}

// Session setting keys in universe_settings (type='config').
const (
	SettingUniverse       = "universe.name"
	SettingScenario       = "scenario.name"
	SettingGreeting       = "greeting.index"
	SettingConnection     = "connection.chat"
	SettingCreated        = "chat.created"
	SettingPromptbookRefs = "promptbook.refs"
	SettingLorebookRefs   = "lorebook.refs"
	SettingImage          = "image.settings"
	SettingImageCounter   = "image.counter"
)

// Manager is the chat/session manager.
type Manager struct {
	store     *storage.Manager
	universes *universe.Manager
	apis      *api.Manager
	scroll    Scroll
	now       func() time.Time

	// Transport / Secrets are wired by main for the reply pipeline
	// (nil = replies unavailable; tests inject fakes).
	transport Transport
	secrets   SecretStore

	// Characters/Users are wired by main for cast seeding and party
	// validation (nil = seed nothing, skip existence checks).
	characters *character.Manager
	users      *user.Manager

	// defaults holds the base party prompts loaded from
	// templates/defaults.json (universe/character/chat text appends to
	// these).
	defaults defaults.User

	// PartyRand drives party probability/keyword selection (nil =
	// math/rand/v2; tests inject deterministic).
	PartyRand func() float64

	// Swipes: ephemeral per-member variant mirrors (in-memory by
	// design, lost on restart). Key 0 = main/universe reply.
	swipeMu      sync.Mutex
	swipes       map[int64]map[int64]*swipeState
	swipeLoaded  map[int64]bool
	SwipeTimeout time.Duration

	genMu    sync.Mutex
	inflight map[generationKey]bool

	// chatLocks serializes logical chat mutations (commit swipes ->
	// validate -> insert/update). Striped to keep the map bounded; a
	// collision only over-serializes two unrelated chats.
	chatLocks [64]sync.Mutex

	jobs *JobManager
}

// lockChat acquires the striped mutation lock for one chat and returns
// its release function. Callers must not hold it across provider calls.
func (m *Manager) lockChat(chatID int64) func() {
	mu := &m.chatLocks[uint64(chatID)%uint64(len(m.chatLocks))]
	mu.Lock()
	return mu.Unlock
}

// generationKey identifies one unique generation target. Different party
// members/connections may run concurrently; the same target may not.
type generationKey struct {
	ChatID       int64
	Kind         string // chat | image | tts
	ConnectionID int64
	Origin       string // user | party:<id>
}

// ErrBusy reports a duplicate in-flight generation for the same target.
var ErrBusy = errors.New("chat: generation already in progress")

// New builds a chat manager. apis/scroll may be nil (session-only use).
func New(store *storage.Manager, universes *universe.Manager, apis *api.Manager, sc Scroll) *Manager {
	m := &Manager{
		store: store, universes: universes, apis: apis, scroll: sc, now: time.Now,
		swipes: map[int64]map[int64]*swipeState{}, swipeLoaded: map[int64]bool{},
		inflight:     map[generationKey]bool{},
		SwipeTimeout: 30 * time.Second,
	}
	m.jobs = newJobManager(m)
	return m
}

// isChatConnectionType reports whether a connection can carry normal
// chat text. image_textgen is deliberately excluded from chat selection.
func isChatConnectionType(t string) bool { return t == "chat" || t == "multimodal" }

// isImageConnectionType reports whether a connection can be an image target.
func isImageConnectionType(t string) bool { return t == "image" || t == "multimodal" }

func (m *Manager) chatConnectionAllowed(ctx context.Context, id int64) (api.Connection, error) {
	conn, err := m.apis.GetConnection(ctx, id)
	if err != nil {
		return api.Connection{}, fmt.Errorf("%w: connection %d not found", apperr.ErrValidation, id)
	}
	if !isChatConnectionType(conn.Type) {
		return api.Connection{}, fmt.Errorf("%w: connection %d is not a chat connection", apperr.ErrValidation, id)
	}
	return conn, nil
}
func (m *Manager) SetReplyDeps(t Transport, s SecretStore) {
	m.transport = t
	m.secrets = s
}

func (m *Manager) acquireGeneration(key generationKey) error {
	m.genMu.Lock()
	defer m.genMu.Unlock()
	if m.inflight[key] {
		return ErrBusy
	}
	m.inflight[key] = true
	return nil
}

func (m *Manager) releaseGeneration(key generationKey) {
	m.genMu.Lock()
	delete(m.inflight, key)
	m.genMu.Unlock()
}

// SetCharacterDeps wires character definitions + the local profile used
// for default party seeding and persona validation.
func (m *Manager) SetCharacterDeps(chars *character.Manager, users *user.Manager) {
	m.characters = chars
	m.users = users
}

// SetDefaults wires the base party prompts loaded from
// templates/defaults.json. Safe to call after New and before serving.
func (m *Manager) SetDefaults(d defaults.User) { m.defaults = d }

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
}

// SessionInfo is the created/loaded session view.
type SessionInfo struct {
	ID               int64               `json:"id"`
	UniverseName     string              `json:"universe"`
	ScenarioName     string              `json:"scenario,omitempty"`
	GreetingIndex    *int                `json:"greeting_index,omitempty"` // nil = none selected
	ConnectionID     int64               `json:"connection_id,omitempty"`
	CreatedAt        int64               `json:"created_at"`
	LastActivity     int64               `json:"last_activity"`
	Instructions     map[string]bool     `json:"instructions,omitempty"`      // per-chat overrides
	PostInstructions map[string]bool     `json:"post_instructions,omitempty"` // per-chat overrides
	Promptbook       map[string]bool     `json:"promptbook,omitempty"`        // per-chat toggles
	PromptbookRefs   []string            `json:"promptbook_refs,omitempty"`   // chat-scoped refs
	LorebookRefs     []string            `json:"lorebook_refs,omitempty"`     // attached user lorebooks
	Party            *PartySettings      `json:"party,omitempty"`             // effective party config
	PartyOverrides   *PartySettingsPatch `json:"party_overrides,omitempty"`   // raw chat overrides
	Image            *ImageSettings      `json:"image,omitempty"`             // effective image config
	ImageOverrides   *ImageSettingsPatch `json:"image_overrides,omitempty"`   // raw chat image overrides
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
	now := m.now().Unix()
	settings := [][2]string{
		{SettingUniverse, opts.UniverseName},
		{SettingScenario, scenarioName},
		{SettingGreeting, strconv.Itoa(greetingIdx)},
		{SettingConnection, strconv.FormatInt(opts.ConnectionID, 10)},
		{SettingCreated, strconv.FormatInt(now, 10)},
		{storage.SettingLastActivity, strconv.FormatInt(now, 10)},
	}
	promptRefs := normalizeRefs(opts.Promptbook)
	if len(promptRefs) > 0 {
		if raw, err := json.Marshal(promptRefs); err == nil {
			settings = append(settings, [2]string{SettingPromptbookRefs, string(raw)})
		}
	}
	for _, kv := range settings {
		if err := m.store.SetUniverseSetting(ctx, id, kv[0], kv[1]); err != nil {
			return SessionInfo{}, err
		}
	}
	// Party row 0 = the original user (spec).
	if err := m.store.PutPartyMember(ctx, id, storage.PartyMember{ID: 0, Persona: 0}); err != nil {
		return SessionInfo{}, err
	}
	// User default characters become party members (universe cards are
	// never auto-seeded; they are imported/activated explicitly).
	if err := m.seedParty(ctx, id); err != nil {
		return SessionInfo{}, err
	}

	// Link the new session to its scroll engine. Session creation is
	// not a rebuild trigger: the log is empty, the greeting
	// materializes on first prompt.
	if m.scroll != nil {
		if err := m.scroll.Open(id); err != nil {
			return SessionInfo{}, fmt.Errorf("chat: link scroll engine: %w", err)
		}
	}

	info := SessionInfo{
		ID: id, UniverseName: opts.UniverseName, ScenarioName: scenarioName,
		ConnectionID: opts.ConnectionID, CreatedAt: now, LastActivity: now,
		PromptbookRefs: promptRefs,
	}
	if greetingIdx >= 0 {
		g := greetingIdx
		info.GreetingIndex = &g
	}
	return info, nil
}

// AppendTurn appends a chatlog row (role + member attribution) and
// notifies the scroll engine. member NULL = internal system.
func (m *Manager) AppendTurn(ctx context.Context, chatID int64, role string, member *int64, text string) (storage.ChatTurn, error) {
	if !validRole(role) {
		return storage.ChatTurn{}, fmt.Errorf("%w: role %q must be user|assistant|system", apperr.ErrValidation, role)
	}
	unlock := m.lockChat(chatID)
	defer unlock()

	// A new human prompt commits any pending swipe first.
	if role == "user" {
		if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
			return storage.ChatTurn{}, err
		}
	}
	// Greeting materialization: first prompt on an empty log with a
	// selected greeting prepends the greeting as an assistant turn.
	greeting, err := m.greetingFor(ctx, chatID)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	turn, err := m.store.AppendTurnWithGreeting(ctx, chatID, role, member, text, greeting)
	if err != nil {
		return storage.ChatTurn{}, err
	}
	m.notify(chatID, scroll.Change{OldestTouched: 0, Kind: scroll.ChangeAppended})
	return turn, nil
}

// validRole reports whether role is an API role.
func validRole(role string) bool {
	switch role {
	case "user", "assistant", "system":
		return true
	}
	return false
}

// greetingFor returns the greeting text to materialize when the log is
// empty, or nil when there is nothing to do. The caller holds the chat
// mutation lock; the storage transaction re-checks emptiness.
func (m *Manager) greetingFor(ctx context.Context, chatID int64) (*string, error) {
	turns, err := m.store.ListChatTurns(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if len(turns) > 0 {
		return nil, nil
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return nil, err
	}
	scenarioName := settings[SettingScenario]
	if scenarioName == "" {
		return nil, nil
	}
	idx, err := strconv.Atoi(settings[SettingGreeting])
	if err != nil || idx < 0 {
		return nil, nil
	}
	card, ok := m.universes.Get(settings[SettingUniverse])
	if !ok {
		return nil, nil
	}
	sc, ok := card.Scenario(scenarioName)
	if !ok || idx >= len(sc.FirstMessages) {
		return nil, nil
	}
	text := sc.FirstMessages[idx]
	return &text, nil
}

// EditTurn replaces a turn's text (clearing its compression state so
// the background compressor recompresses) and notifies the engine with
// the turn id as oldest touched.
func (m *Manager) EditTurn(ctx context.Context, chatID, turnID int64, text string) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
		return err
	}
	if err := m.store.EditChatTurnText(ctx, chatID, turnID, text); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeEdited})
	return nil
}

// DeleteTurn removes a turn and notifies the engine with the turn id
// as oldest touched.
func (m *Manager) DeleteTurn(ctx context.Context, chatID, turnID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
		return err
	}
	if err := m.store.DeleteChatTurn(ctx, chatID, turnID); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{OldestTouched: turnID, Kind: scroll.ChangeDeleted})
	return nil
}

// MoveTurn reorders one turn by position (beforeTurnID = 0 moves to the
// end) and notifies the engine with the boundary the order flipped at.
func (m *Manager) MoveTurn(ctx context.Context, chatID, turnID, beforeTurnID int64) error {
	if turnID == beforeTurnID {
		return nil
	}
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
		return err
	}
	if err := m.store.MoveChatTurn(ctx, chatID, turnID, beforeTurnID); err != nil {
		return err
	}
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return err
	}
	oldest := turnID
	if beforeTurnID > 0 && beforeTurnID < oldest {
		oldest = beforeTurnID
	}
	m.notify(chatID, scroll.Change{OldestTouched: oldest, Kind: scroll.ChangeReordered})
	return nil
}

// ListTurns returns the full in-order history.
func (m *Manager) ListTurns(ctx context.Context, chatID int64) ([]storage.ChatTurn, error) {
	return m.store.ListChatTurns(ctx, chatID)
}

// ContextWindow proxies the pull to the scroll engine.
func (m *Manager) ContextWindow(ctx context.Context, chatID int64) (scroll.Payload, error) {
	if m.scroll == nil {
		return scroll.Payload{}, fmt.Errorf("chat: no scroll engine attached")
	}
	return m.scroll.ContextWindow(ctx, chatID)
}

// KeepAlive bumps the session activity and refreshes the scroll
// engine's same-session clock without forcing a rebuild.
func (m *Manager) KeepAlive(ctx context.Context, chatID int64) (int64, error) {
	if err := m.store.TouchActivity(ctx, chatID); err != nil {
		return 0, err
	}
	activity, err := m.store.LastActivity(ctx, chatID)
	if err != nil {
		return 0, err
	}
	if scrollEngine, ok := m.scroll.(interface{ RefreshActivity(int64, int64) }); ok {
		scrollEngine.RefreshActivity(chatID, activity)
	}
	return activity, nil
}

// PayloadPreview is a dry-run of the next provider request (no turn is
// persisted, no secret is included).
type PayloadPreview struct {
	ConnectionID int64          `json:"connection_id,omitempty"`
	Provider     string         `json:"provider,omitempty"`
	Model        string         `json:"model,omitempty"`
	BaseURL      string         `json:"base_url,omitempty"`
	Stream       bool           `json:"stream"`
	Blocks       []scroll.Block `json:"blocks"`
	Messages     []api.Message  `json:"messages"`
	Body         map[string]any `json:"body,omitempty"`
	Warning      string         `json:"warning,omitempty"`
}

// PreviewPayload builds the scroll blocks, provider messages, and final
// request body for a draft prompt without appending it.
func (m *Manager) PreviewPayload(ctx context.Context, chatID int64, text string) (PayloadPreview, error) {
	payload, err := m.ContextWindow(ctx, chatID)
	if err != nil {
		return PayloadPreview{}, err
	}
	names, err := m.partyNames(ctx, chatID)
	if err != nil {
		return PayloadPreview{}, err
	}
	msgs := messagesFromPayload(payload, names, m.regexEngine(ctx, chatID), m.profileName(ctx))
	draft := strings.TrimSpace(text)
	if draft != "" {
		if n := len(msgs); n > 0 && msgs[n-1].Role == "user" {
			msgs[n-1].Content += "\n\n" + draft
		} else {
			msgs = append(msgs, api.Message{Role: "user", Content: draft})
		}
	}

	preview := PayloadPreview{Blocks: payload.Blocks, Messages: msgs, Stream: true}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return PayloadPreview{}, err
	}
	connID, _ := parseInt64(settings[SettingConnection])
	var rc *api.ResolvedConnection
	if connID > 0 && m.apis != nil {
		resolved, err := m.apis.ResolveConnection(ctx, connID)
		if err != nil {
			preview.Warning = err.Error()
		} else {
			rc = &resolved
			preview.ConnectionID = resolved.ID
			preview.Provider = resolved.API
			preview.Model = resolved.Model
			preview.BaseURL = resolved.Connection
		}
	} else {
		preview.Warning = "no connection configured"
	}
	if rc != nil {
		opts := chatOptionsFrom(rc.Params)
		preview.Stream = opts.Stream
		preview.Body = api.BuildRequestBody(*rc, msgs, opts)
	}
	return preview, nil
}

// SessionInfo loads the session view from universe_settings.
func (m *Manager) SessionInfo(ctx context.Context, chatID int64) (SessionInfo, error) {
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return SessionInfo{}, err
	}
	universeName := settings[SettingUniverse]
	if universeName == "" {
		return SessionInfo{}, fmt.Errorf("chat: session %d has no universe stamp", chatID)
	}
	connectionID, _ := strconv.ParseInt(settings[SettingConnection], 10, 64)
	createdTs, _ := strconv.ParseInt(settings[SettingCreated], 10, 64)
	activity, err := m.store.LastActivity(ctx, chatID)
	if err != nil {
		return SessionInfo{}, err
	}
	info := SessionInfo{
		ID: chatID, UniverseName: universeName,
		ScenarioName: settings[SettingScenario],
		ConnectionID: connectionID, CreatedAt: createdTs, LastActivity: activity,
		Instructions:     ParseToggles(settings[SettingToggles]),
		PostInstructions: ParseToggles(settings[SettingPostToggles]),
		Promptbook:       ParseToggles(settings[SettingPromptbookToggles]),
		PromptbookRefs:   parseRefs(settings[SettingPromptbookRefs]),
		LorebookRefs:     parseRefs(settings[SettingLorebookRefs]),
	}
	if party, err := m.EffectivePartySettings(ctx, chatID); err == nil {
		info.Party = &party
	}
	info.PartyOverrides = ParsePartySettingsPatch(settings[SettingParty])
	if img, err := m.EffectiveImageSettings(ctx, chatID); err == nil {
		info.Image = &img
	}
	info.ImageOverrides = ParseImageSettingsPatch(settings[SettingImage])
	if idx, err := strconv.Atoi(settings[SettingGreeting]); err == nil && idx >= 0 {
		g := idx
		info.GreetingIndex = &g
	}
	return info, nil
}

// --- Party roster (membership; definitions live in the character
// system). Party changes don't notify scroll yet: the engine doesn't
// consume party until the character system lands.

// ListParty returns the roster in id order.
func (m *Manager) ListParty(ctx context.Context, chatID int64) ([]storage.PartyMember, error) {
	return m.store.ListPartyMembers(ctx, chatID)
}

// PutPartyMember upserts one roster entry (id 0 = original user).
func (m *Manager) PutPartyMember(ctx context.Context, chatID int64, p storage.PartyMember) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
		return err
	}
	m.ClearQueued(chatID)
	if p.ID < 0 {
		return fmt.Errorf("%w: party id must be >= 0", apperr.ErrValidation)
	}
	if p.ID == 0 {
		if p.Persona < 0 {
			return fmt.Errorf("%w: user persona must be >= 0", apperr.ErrValidation)
		}
	} else if p.Persona < 1 {
		return fmt.Errorf("%w: party persona must be > 0", apperr.ErrValidation)
	}
	if err := m.validatePersona(ctx, p.Persona); err != nil {
		return err
	}
	cfg, err := normalizePartyConfig(p.Config)
	if err != nil {
		return err
	}
	p.Config = cfg
	if err := m.store.PutPartyMember(ctx, chatID, p); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// DeletePartyMember removes one roster entry, committing any pending
// response for that member first. Row 0 (the user placeholder) is
// removable too; historical turns keep member 0 attribution.
func (m *Manager) DeletePartyMember(ctx context.Context, chatID, memberID int64) error {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllSwipesLocked(ctx, chatID); err != nil {
		return err
	}
	m.ClearQueued(chatID)
	if err := m.store.DeletePartyMember(ctx, chatID, memberID); err != nil {
		return err
	}
	if err := m.store.DeleteSwipe(ctx, chatID, memberID); err != nil {
		return err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return nil
}

// NotifyLorebook reports a unified lorebook mutation to the scroll
// engine. Chat-scoped actions preserve the append/update path; other
// homes use InvalidateAll at the HTTP layer.
func (m *Manager) NotifyLorebook(chatID, entryID int64, action scroll.ChangeAction) {
	m.notify(chatID, scroll.Change{
		Kind: scroll.ChangeLorebook, RefID: entryID, Action: action,
	})
}

// notify reports a change to the scroll engine (no-op when unattached).
func (m *Manager) notify(chatID int64, change scroll.Change) {
	if m.scroll == nil {
		return
	}
	m.scroll.Notify(chatID, change)
}

// scrollInvalidator is optionally implemented by the scroll manager.
// Kept as an assertion so the three-call Scroll boundary stays small
// and test fakes keep compiling.
type scrollInvalidator interface {
	NotifyAll(change scroll.Change)
}

// InvalidateAll asks scroll to rebuild every open session. Used when a
// cross-chat input changes the static block (promptbook edits, user
// profile changes). No-op when the attached scroll lacks the extension.
func (m *Manager) InvalidateAll() {
	if m.scroll == nil {
		return
	}
	if inv, ok := m.scroll.(scrollInvalidator); ok {
		inv.NotifyAll(scroll.Change{Kind: scroll.ChangeSettings})
	}
}

// scrollForgetter is optionally implemented by the scroll manager so
// deleting a chat can drop its engine without widening the main boundary.
type scrollForgetter interface {
	Forget(chatID int64)
}

// DeleteSession permanently removes a chat: pending swipes are
// discarded, Chat_[ID].db and its image assets are deleted, and the
// scroll engine is dropped.
func (m *Manager) DeleteSession(ctx context.Context, chatID int64) error {
	// Cancel/await jobs before taking the mutation lock: a finishing job
	// may still need the lock to append its turn.
	m.CancelChat(ctx, chatID)
	unlock := m.lockChat(chatID)
	defer unlock()
	m.clearSwipe(chatID)
	if err := m.store.DeleteChat(ctx, chatID); err != nil {
		return err
	}
	_ = os.RemoveAll(filepath.Join(m.store.DataDir(), "images", strconv.FormatInt(chatID, 10)))
	if m.scroll != nil {
		if f, ok := m.scroll.(scrollForgetter); ok {
			f.Forget(chatID)
		}
	}
	return nil
}

// Close stops background work owned by the manager (swipe timers and
// job scheduling). Call it before closing storage.
func (m *Manager) Close(ctx context.Context) {
	m.swipeMu.Lock()
	for _, states := range m.swipes {
		for _, st := range states {
			if st.timer != nil {
				st.timer.Stop()
			}
		}
	}
	m.swipes = map[int64]map[int64]*swipeState{}
	m.swipeLoaded = map[int64]bool{}
	m.swipeMu.Unlock()
	if m.jobs != nil {
		m.jobs.Close(ctx)
	}
}

// normalizeRefs trims, drops empties, and dedupes promptbook names
// (first occurrence wins, preserving selection order).
func normalizeRefs(in []string) []string {
	out := make([]string, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, raw := range in {
		name := strings.TrimSpace(raw)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		out = append(out, name)
	}
	return out
}

// parseRefs reads the JSON string array stored in universe_settings.
// Malformed values are treated as no refs (never fail a session read).
func parseRefs(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var refs []string
	if err := json.Unmarshal([]byte(raw), &refs); err != nil {
		return nil
	}
	return normalizeRefs(refs)
}
