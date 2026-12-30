// Package party owns the chat-scoped party aggregate: roster, triggers,
// sticky presence, per-turn selection, and stage ordering. It is the single
// SQL writer of party_state and party_member and opens chat databases only
// through chat.Store sessions.
package party

import (
	"context"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/storage"

	"chronicles-decree/server/internal/promptscope"
)

const (
	UserMemberID = "user"

	// FallbackLongestWaiting lets the member who spoke longest ago reply in a
	// turn that triggers nobody.
	FallbackNone           = "none"
	FallbackLongestWaiting = "longest_waiting"

	OrderRoster = "roster"
	OrderRandom = "random"

	// ResponseParallel and ResponseSequential give each member a call of its
	// own; sequential calls always run in turn and see the replies before them.
	ResponseParallel   = "parallel"
	ResponseSequential = "sequential"
	ResponseGrouped    = "grouped"

	UniverseReactionOff        = "off"
	UniverseReactionUser       = "user"
	UniverseReactionGrouped    = "grouped"
	UniverseReactionIndividual = "individual"

	TriggerModeNormal = "normal"
	TriggerModeSticky = "sticky"

	// DefaultMatchTurns has keywords read the newest story reply only.
	DefaultMatchTurns = 1

	StageGroup     = promptscope.StagePartyGroup
	OffstageOutput = "OFFSTAGE"

	SettingEnabled                = "party.enabled"
	SettingResponseConnectionID   = "party.response_connection_id"
	SettingGenerationConnectionID = "party.generation_connection_id"
	// SettingWorldAdvance limits how far a reaction to the party moves the scene.
	SettingWorldAdvance = "party.world_advance"

	OverrideResponseConnectionID   = "response_connection_id"
	OverrideGenerationConnectionID = "generation_connection_id"
	OverrideInstructionAppend      = "instruction_append"
)

// Character is the resolved character projection needed by the party manager.
type Character struct {
	ID   string
	Name string
}

// Hooks are the optional cross-domain closures injected by space composition.
// Nil hooks skip the corresponding check or resolution.
type Hooks struct {
	// ChatExists reports whether a chat is registered. Nil skips the registry
	// check when acquiring an existing chat database.
	ChatExists func(ctx context.Context, chatID string) error
	// ResolveCharacter resolves a profile character sheet by id. Nil accepts
	// and skips character resolution.
	ResolveCharacter func(ctx context.Context, id string) (Character, error)
	// ProfilePersona returns the profile persona character id and name used to
	// initialize the user row. Nil yields an empty profile persona.
	ProfilePersona func(ctx context.Context) (characterID, name string, err error)
	// ConnectionExists reports whether a profile connection id exists. Nil
	// skips connection validation.
	ConnectionExists func(ctx context.Context, id string) (bool, error)
	// RefreshGreeting runs apply inside the roster transaction and updates the
	// names in an untouched opening greeting. Nil only runs apply.
	RefreshGreeting func(ctx context.Context, tx storage.Tx, apply func() error) error
	// MemberRenamed writes a new name into the chat's messages inside the roster
	// transaction and returns the first one it changed; RenameDone announces
	// them afterwards. Nil does nothing.
	MemberRenamed func(ctx context.Context, tx storage.Tx, memberID, from, to string, tell bool) (string, error)
	RenameDone    func(chatID, oldestRowID string)
	// CharactersJoined runs inside the roster transaction after a Put that
	// brought characters the roster did not have. Nil does nothing.
	CharactersJoined func(ctx context.Context, tx storage.Tx, ids []string) error
}

// User is the configured user/persona roster row.
type User struct {
	Name        string `json:"name"`
	CharacterID string `json:"character_id"`
}

// Member is one NPC party roster row with its persisted flow state.
type Member struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	CharacterID string          `json:"character_id"`
	Enabled     bool            `json:"enabled"`
	Present     bool            `json:"present"`
	TriggerMode string          `json:"trigger_mode"`
	Triggers    []string        `json:"triggers"`
	Toggles     map[string]bool `json:"toggles"`
	ToggleState map[string]any  `json:"toggle_state"`
	// MatchTurns, Fuzzy, WordOrder, and Cooldown mean what they mean on a lore entry.
	MatchTurns   int            `json:"match_turns"`
	Fuzzy        bool           `json:"fuzzy"`
	WordOrder    string         `json:"word_order"`
	Cooldown     int            `json:"cooldown"`
	ConnectionID string         `json:"connection_id"`
	Overrides    map[string]any `json:"overrides"`
	CreatedAt    int64          `json:"created_at"`
	UpdatedAt    int64          `json:"updated_at"`
	Revision     int64          `json:"revision"`
}

// Party is the full party aggregate returned by Get/Put.
type Party struct {
	User             User     `json:"user"`
	Members          []Member `json:"members"`
	Fallback         string   `json:"fallback"`
	Order            string   `json:"order"`
	ResponseMode     string   `json:"response_mode"`
	UniverseReaction string   `json:"universe_reaction"`
	CreatedAt        int64    `json:"created_at"`
	UpdatedAt        int64    `json:"updated_at"`
	Revision         int64    `json:"revision"`
}

// UserInput configures the user row in a roster replacement.
type UserInput struct {
	Name        string `json:"name"`
	CharacterID string `json:"character_id"`
}

// MemberInput configures one NPC row in a roster replacement. Empty ID
// allocates a new member id; pointer fields preserve existing flow state when
// nil.
type MemberInput struct {
	ID           string          `json:"id"`
	Name         string          `json:"name"`
	CharacterID  string          `json:"character_id"`
	Enabled      *bool           `json:"enabled,omitempty"`
	Present      *bool           `json:"present,omitempty"`
	TriggerMode  string          `json:"trigger_mode"`
	Triggers     []string        `json:"triggers"`
	Toggles      map[string]bool `json:"toggles"`
	ToggleState  map[string]any  `json:"toggle_state"`
	MatchTurns   *int            `json:"match_turns,omitempty"`
	Fuzzy        *bool           `json:"fuzzy,omitempty"`
	WordOrder    *string         `json:"word_order,omitempty"`
	Cooldown     *int            `json:"cooldown,omitempty"`
	ConnectionID string          `json:"connection_id"`
	Overrides    map[string]any  `json:"overrides"`
}

// PutInput is a roster replacement with revision CAS.
type PutInput struct {
	ExpectedRevision int64         `json:"expected_revision"`
	User             UserInput     `json:"user"`
	Members          []MemberInput `json:"members"`
	Fallback         string        `json:"fallback"`
	Order            string        `json:"order"`
	ResponseMode     string        `json:"response_mode"`
	UniverseReaction string        `json:"universe_reaction"`
}

// TurnCounts are the turn counters trigger tokens evaluate against.
type TurnCounts struct {
	Universe int
	Round    int
	Any      int
}

// TriggerContext carries per-turn trigger inputs for pure selection.
// Active is the active-label set: a trigger token with no known prefix matches
// Active[token]; Active[m.ID] or Explicit[m.ID] selects that member directly.
type TriggerContext struct {
	Counts TurnCounts
	// Story is what keywords read and cooldowns count on: the user's messages
	// and the story's replies up to the newest one, without any party message
	// or world reaction, so no member sets off another. LastPlaced maps a member
	// id to the last reply it gave by itself before this turn.
	Story         lore.Context
	Active        map[string]bool
	ActiveToggles map[string]bool
	Explicit      map[string]bool
	Unresolvable  map[string]bool
	// LastSpoke ranks members by when they last spoke before this turn's party
	// replies; a member that never spoke is absent.
	LastSpoke map[string]int
	Seed      int64
	Rand      func() float64
}

// Selection is the per-turn party selection. It is computed, never stored.
// PresenceChanges maps member ids newly entering sticky presence this turn
// (entries are true only); callers persist it with Manager.ApplyPresence.
type Selection struct {
	ResponseMode string
	Grouped      bool
	// Asked marks members the user asked to reply (SelectAsked). Their replies
	// leave presence as it is.
	Asked           bool
	Members         []Member
	UniverseMode    string
	Reacting        []Member
	DeferredNotice  bool
	PresenceChanges map[string]bool
	Skipped         []string
}

// StageSlot is one reserved in-memory stage position.
type StageSlot struct {
	Stage    string
	Position int64
	MemberID string
	Kind     string
}

// GroupSection is one parsed grouped-output section before member mapping.
type GroupSection struct {
	Name string `json:"name"`
	Text string `json:"text"`
}

// MemberSection is one grouped-output section mapped to a selected member.
type MemberSection struct {
	MemberID string `json:"member_id"`
	Name     string `json:"name"`
	Text     string `json:"text"`
}
