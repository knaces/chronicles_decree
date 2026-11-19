// Party engine settings and roster helpers.
//
// Two chat-level generation settings (user defaults + per-chat override):
//
//	party_response    grouped | individual
//	universe_response user | grouped | individual
//
// Per-member config selects participation: enabled + concurrent triggers
// (turn counter, probability, single-turn keywords, toggled keywords) +
// connection/state.
package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/scroll"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

// Party turn-counter bases: what counts as a turn.
const (
	PartyTurnBasisUniverse = "universe"
	PartyTurnBasisRound    = "round"
	PartyTurnBasisAny      = "any"
)

// Party generation modes.
const (
	PartyResponseGrouped    = "grouped"
	PartyResponseIndividual = "individual"
	// PartyResponseTurn is individual generation for one trigger-selected
	// member per round, rotating by last-spoken order.
	PartyResponseTurn = "individual-turn"

	UniverseResponseUser       = "user"
	UniverseResponseGrouped    = "grouped"
	UniverseResponseIndividual = "individual"

	PartySortPosition = "position"
	PartySortRandom   = "random"

	PartyConnParty = "party"
	PartyConnChat  = "chat"
)

// SettingParty is the chat override key for party settings.
const SettingParty = chatsettings.Party

// PartyTriggers is the concurrent trigger set. Any enabled trigger can
// make the member speak on a turn; they are ORed, not selected from.
type PartyTriggers struct {
	Turn        *PartyTurnTrigger        `json:"turn,omitempty"`
	Probability *PartyProbabilityTrigger `json:"probability,omitempty"`
	Keywords    *PartyKeywordTrigger     `json:"keywords,omitempty"`
	Toggle      *PartyToggleTrigger      `json:"toggle,omitempty"`
}

// PartyTurnTrigger fires on a cadence. Every 0 disables it, 1 means every
// turn, 2+ fires when the selected counter is a multiple of Every.
type PartyTurnTrigger struct {
	Every int    `json:"every,omitempty"`
	Basis string `json:"basis,omitempty"` // universe | round | any
}

// PartyProbabilityTrigger fires with a fixed chance per turn.
type PartyProbabilityTrigger struct {
	Chance float64 `json:"chance,omitempty"` // 0..1
}

// PartyKeywordTrigger fires on the turn whose text mentions a keyword.
type PartyKeywordTrigger struct {
	Keywords []string `json:"keywords,omitempty"`
}

// PartyToggleTrigger turns a member on when a keyword appears and keeps
// them speaking until manually toggled off or sent OFFSTAGE.
type PartyToggleTrigger struct {
	Keywords []string `json:"keywords,omitempty"`
	Active   bool     `json:"active,omitempty"`
}

// PartyConfig is the typed shape of party.config (JSON on the roster
// row). Unknown keys are preserved by the store.
type PartyConfig struct {
	Enabled      *bool          `json:"enabled,omitempty"`
	Triggers     *PartyTriggers `json:"triggers,omitempty"`
	ConnectionID int64          `json:"connection_id,omitempty"`
	State        map[string]any `json:"state,omitempty"`
}

// IsEnabled resolves the enabled default (true when unset).
func (c PartyConfig) IsEnabled() bool { return c.Enabled == nil || *c.Enabled }

// ParsePartyConfig decodes a stored config blob (tolerates empty/garbage).
func ParsePartyConfig(raw string) PartyConfig {
	var cfg PartyConfig
	if raw == "" {
		return cfg
	}
	_ = json.Unmarshal([]byte(raw), &cfg)
	return cfg
}

// EncodePartyConfig validates and serializes a config (empty -> "").
func EncodePartyConfig(cfg PartyConfig) (string, error) {
	if err := validatePartyConfig(cfg); err != nil {
		return "", err
	}
	if cfg.Enabled == nil && cfg.Triggers == nil && cfg.ConnectionID == 0 && len(cfg.State) == 0 {
		return "", nil
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return "", fmt.Errorf("chat: party config: %w", err)
	}
	return string(b), nil
}

func validatePartyConfig(cfg PartyConfig) error {
	if tr := cfg.Triggers; tr != nil {
		if turn := tr.Turn; turn != nil {
			if turn.Every < 0 {
				return fmt.Errorf("%w: party turn counter must be >= 0", apperr.ErrValidation)
			}
			switch turn.Basis {
			case "", PartyTurnBasisUniverse, PartyTurnBasisRound, PartyTurnBasisAny:
			default:
				return fmt.Errorf("%w: party turn basis %q must be universe|round|any",
					apperr.ErrValidation, turn.Basis)
			}
		}
		if prob := tr.Probability; prob != nil && (prob.Chance < 0 || prob.Chance > 1) {
			return fmt.Errorf("%w: party probability trigger needs chance in 0..1", apperr.ErrValidation)
		}
	}
	if cfg.ConnectionID < 0 {
		return fmt.Errorf("%w: party connection id must be >= 0", apperr.ErrValidation)
	}
	return nil
}

// PartySettings is the effective party generation configuration.
type PartySettings struct {
	Enabled                     bool   `json:"enabled"`
	PartyResponse               string `json:"party_response"`
	UniverseResponse            string `json:"universe_response"`
	Sort                        string `json:"sort"`
	GroupConnection             string `json:"group_connection"`
	ChainLimit                  int    `json:"chain_limit"`
	PartyResponseConnectionID   int64  `json:"party_response_connection"`
	PartyGenerationConnectionID int64  `json:"party_generation_connection"`

	// PartyGeneration / UniverseGeneration hold the resolved generation
	// prompts (defaults + profile/chat appends).
	PartyGeneration    defaults.PartyGeneration    `json:"party_generation"`
	UniverseGeneration defaults.UniverseGeneration `json:"universe_generation"`

	// UniverseResponseStateNotes includes volatile state notes in party
	// reactions (the main scene reply always includes them).
	UniverseResponseStateNotes bool `json:"universe_response_state_notes"`
}

// PacingPatch overrides a pacing selection (nil = inherit).
type PacingPatch struct {
	Select []string `json:"select,omitempty"`
	Index  *int     `json:"index,omitempty"`
}

// PartyGenerationPatch appends generation text at one layer.
type PartyGenerationPatch struct {
	Single       *string `json:"single,omitempty"`
	Group        *string `json:"group,omitempty"`
	PostInstruct *string `json:"post_instruct,omitempty"`
}

// UniverseUserGenerationPatch overrides the scene-reply tail.
type UniverseUserGenerationPatch struct {
	Header        *string `json:"header,omitempty"`
	Footer        *string `json:"footer,omitempty"`
	FinalInstruct *string `json:"final_instruct,omitempty"`
}

// UniversePartyGenerationPatch overrides the party-response tail.
type UniversePartyGenerationPatch struct {
	Pacing        *PacingPatch `json:"pacing,omitempty"`
	Header        *string      `json:"header,omitempty"`
	Footer        *string      `json:"footer,omitempty"`
	PostInstruct  *string      `json:"post_instruct,omitempty"`
	FinalInstruct *string      `json:"final_instruct,omitempty"`
	ConnectionID  *int64       `json:"connection_id,omitempty"`
}

// UniverseGenerationPatch overrides the two universe response surfaces.
type UniverseGenerationPatch struct {
	User  *UniverseUserGenerationPatch  `json:"user,omitempty"`
	Party *UniversePartyGenerationPatch `json:"party,omitempty"`
}

// PartySettingsPatch is the override shape (nil = inherit).
type PartySettingsPatch struct {
	Enabled                     *bool   `json:"enabled,omitempty"`
	PartyResponse               *string `json:"party_response,omitempty"`
	UniverseResponse            *string `json:"universe_response,omitempty"`
	Sort                        *string `json:"sort,omitempty"`
	GroupConnection             *string `json:"group_connection,omitempty"`
	ChainLimit                  *int    `json:"chain_limit,omitempty"`
	PartyResponseConnectionID   *int64  `json:"party_response_connection,omitempty"`
	PartyGenerationConnectionID *int64  `json:"party_generation_connection,omitempty"`

	PartyGeneration    *PartyGenerationPatch    `json:"party_generation,omitempty"`
	UniverseGeneration *UniverseGenerationPatch `json:"universe_generation,omitempty"`

	UniverseResponseStateNotes *bool `json:"universe_response_state_notes,omitempty"`

	// Clear names override keys that should return to the inherited
	// value. It is consumed while merging the stored patch and is never
	// persisted as an override key.
	Clear []string `json:"clear,omitempty"`
}

// DefaultPartySettings is the built-in structural baseline. Prompt text
// is not a default here: base prompts come from defaults.json and
// profile/chat text appends to them.
func DefaultPartySettings() PartySettings {
	return PartySettings{
		Enabled:                    true,
		PartyResponse:              PartyResponseGrouped,
		UniverseResponse:           UniverseResponseUser,
		Sort:                       PartySortPosition,
		GroupConnection:            PartyConnParty,
		ChainLimit:                 4,
		UniverseResponseStateNotes: true,
	}
}

// Validate checks the enum values + chain bounds.
func (s PartySettings) Validate() error {
	switch s.PartyResponse {
	case PartyResponseGrouped, PartyResponseIndividual, PartyResponseTurn:
	default:
		return fmt.Errorf("%w: party_response %q must be grouped|individual|individual-turn", apperr.ErrValidation, s.PartyResponse)
	}
	switch s.UniverseResponse {
	case UniverseResponseUser, UniverseResponseGrouped, UniverseResponseIndividual:
	default:
		return fmt.Errorf("%w: universe_response %q must be user|grouped|individual", apperr.ErrValidation, s.UniverseResponse)
	}
	switch s.Sort {
	case PartySortPosition, PartySortRandom:
	default:
		return fmt.Errorf("%w: sort %q must be position|random", apperr.ErrValidation, s.Sort)
	}
	switch s.GroupConnection {
	case PartyConnParty, PartyConnChat:
	default:
		return fmt.Errorf("%w: group_connection %q must be party|chat", apperr.ErrValidation, s.GroupConnection)
	}
	if s.ChainLimit < 1 || s.ChainLimit > 32 {
		return fmt.Errorf("%w: chain_limit must be 1..32", apperr.ErrValidation)
	}
	if s.PartyResponseConnectionID < 0 || s.PartyGenerationConnectionID < 0 {
		return fmt.Errorf("%w: party connection ids must be >= 0", apperr.ErrValidation)
	}
	if s.UniverseGeneration.Party.ConnectionID < 0 {
		return fmt.Errorf("%w: universe party connection id must be >= 0", apperr.ErrValidation)
	}
	if s.UniverseGeneration.Party.Pacing.Index < 0 {
		return fmt.Errorf("%w: party pacing index must be >= 0", apperr.ErrValidation)
	}
	return nil
}

// ParsePartySettingsPatch decodes a JSON patch (empty/garbage -> nil).
func ParsePartySettingsPatch(raw string) *PartySettingsPatch {
	if raw == "" {
		return nil
	}
	var p PartySettingsPatch
	if err := json.Unmarshal([]byte(raw), &p); err != nil {
		return nil
	}
	return &p
}

// Apply merges a patch over a settings value.
func (s PartySettings) Apply(p *PartySettingsPatch) PartySettings {
	if p == nil {
		return s
	}
	if p.Enabled != nil {
		s.Enabled = *p.Enabled
	}
	if p.PartyResponse != nil {
		s.PartyResponse = *p.PartyResponse
	}
	if p.UniverseResponse != nil {
		s.UniverseResponse = *p.UniverseResponse
	}
	if p.Sort != nil {
		s.Sort = *p.Sort
	}
	if p.GroupConnection != nil {
		s.GroupConnection = *p.GroupConnection
	}
	if p.ChainLimit != nil {
		s.ChainLimit = *p.ChainLimit
	}
	// Instruction fields are APPENDS, never replacements. Each layer
	// contributes its non-empty text in resolution order.
	s.PartyGeneration = applyPartyGeneration(s.PartyGeneration, p.PartyGeneration)
	s.UniverseGeneration = applyUniverseGeneration(s.UniverseGeneration, p.UniverseGeneration)
	if p.PartyResponseConnectionID != nil && *p.PartyResponseConnectionID > 0 {
		s.PartyResponseConnectionID = *p.PartyResponseConnectionID
	}
	if p.PartyGenerationConnectionID != nil && *p.PartyGenerationConnectionID > 0 {
		s.PartyGenerationConnectionID = *p.PartyGenerationConnectionID
	}
	if p.UniverseResponseStateNotes != nil {
		s.UniverseResponseStateNotes = *p.UniverseResponseStateNotes
	}
	return s
}

// applyPartyGeneration appends one layer of party-generation text.
func applyPartyGeneration(base defaults.PartyGeneration, p *PartyGenerationPatch) defaults.PartyGeneration {
	if p == nil {
		return base
	}
	base.Single = appendText(base.Single, p.Single)
	base.Group = appendText(base.Group, p.Group)
	base.PostInstruct = appendText(base.PostInstruct, p.PostInstruct)
	return base
}

// applyUniverseGeneration overlays one layer of universe generation
// settings. Instruction text appends; wrappers and the user final replace
// when present (an explicit empty final disables the anchor).
func applyUniverseGeneration(base defaults.UniverseGeneration, p *UniverseGenerationPatch) defaults.UniverseGeneration {
	if p == nil {
		return base
	}
	if u := p.User; u != nil {
		if u.Header != nil {
			base.User.Header = strings.TrimSpace(*u.Header)
		}
		if u.Footer != nil {
			base.User.Footer = strings.TrimSpace(*u.Footer)
		}
		if u.FinalInstruct != nil {
			base.User.FinalInstruct = strings.TrimSpace(*u.FinalInstruct)
		}
	}
	if u := p.Party; u != nil {
		if u.Header != nil {
			base.Party.Header = strings.TrimSpace(*u.Header)
		}
		if u.Footer != nil {
			base.Party.Footer = strings.TrimSpace(*u.Footer)
		}
		base.Party.PostInstruct = appendText(base.Party.PostInstruct, u.PostInstruct)
		base.Party.FinalInstruct = appendText(base.Party.FinalInstruct, u.FinalInstruct)
		if u.Pacing != nil {
			if u.Pacing.Select != nil {
				base.Party.Pacing.Select = u.Pacing.Select
			}
			if u.Pacing.Index != nil {
				base.Party.Pacing.Index = *u.Pacing.Index
			}
		}
		if u.ConnectionID != nil && *u.ConnectionID >= 0 {
			base.Party.ConnectionID = *u.ConnectionID
		}
	}
	return base
}

// appendText joins one prompt layer with the next. Empty layers are
// skipped so a missing card append leaves the base untouched.
func appendText(base string, add *string) string {
	if add == nil || strings.TrimSpace(*add) == "" {
		return base
	}
	next := strings.TrimSpace(*add)
	if strings.TrimSpace(base) == "" {
		return next
	}
	return strings.TrimSpace(base) + "\n\n" + next
}

// partySettingsLayer resolves:
//
//	defaults.json base -> user profile appends + connection defaults ->
//	chat appends
//
// Universe and character cards never contribute party prompt text.
var partySettingsLayer = settingsLayer[PartySettings, PartySettingsPatch]{
	profileKey: "party",
	chatKey:    chatsettings.Party,
	defaults: func(m *Manager) PartySettings {
		s := DefaultPartySettings()
		base := defaults.EnsureUser(m.defaults)
		s.PartyGeneration = base.PartyGeneration
		s.UniverseGeneration = base.UniverseGeneration
		return s
	},
	apply: func(s PartySettings, p *PartySettingsPatch) PartySettings { return s.Apply(p) },
	customize: func(ctx context.Context, m *Manager, settings map[string]string, profile *user.Profile, v PartySettings) PartySettings {
		if profile == nil {
			return v
		}
		// Generation text lives in the top-level user.config.party_generation
		// and user.config.universe_generation blocks, not under "party".
		if raw, ok := profile.Config["party_generation"]; ok {
			v.PartyGeneration = applyPartyGeneration(v.PartyGeneration, decodeProfilePatch[PartyGenerationPatch](raw))
		}
		if raw, ok := profile.Config["universe_generation"]; ok {
			v.UniverseGeneration = applyUniverseGeneration(v.UniverseGeneration, decodeProfilePatch[UniverseGenerationPatch](raw))
		}
		// Per-universe exceptions override the profile default for the
		// universe party-response connection only.
		if name := settings[chatsettings.Universe]; name != "" && m.users != nil {
			if cfg := m.users.UniverseOverride(ctx, name); cfg != nil {
				if ug, ok := cfg["universe_generation"].(map[string]any); ok {
					if party, ok := ug["party"].(map[string]any); ok {
						if raw, exists := party["connection_id"]; exists {
							v.UniverseGeneration.Party.ConnectionID = intFromAny(raw)
						}
					}
				}
			}
		}
		if resp, gen := connectionDefaults(profile.Config); resp > 0 || gen > 0 {
			if resp > 0 {
				v.PartyResponseConnectionID = resp
			}
			if gen > 0 {
				v.PartyGenerationConnectionID = gen
			}
		}
		return v
	},
}

// EffectivePartySettings returns the resolved party configuration.
func (m *Manager) EffectivePartySettings(ctx context.Context, chatID int64) (PartySettings, error) {
	_, effective, err := partySettingsLayer.resolve(ctx, m, chatID)
	return effective, err
}

// connectionDefaults reads user.config.connections role defaults.
func connectionDefaults(config map[string]any) (partyResponse, partyGeneration int64) {
	raw, ok := config["connections"].(map[string]any)
	if !ok {
		return 0, 0
	}
	return intFromAny(raw["party_response_connection"]), intFromAny(raw["party_generation_connection"])
}

func intFromAny(v any) int64 {
	switch n := v.(type) {
	case int:
		return int64(n)
	case int64:
		return n
	case float64:
		return int64(n)
	case json.Number:
		if i, err := n.Int64(); err == nil {
			return i
		}
	}
	return 0
}

func intValue(v any) int { return int(intFromAny(v)) }

// AddPartyMember inserts one NPC row with a monotonic id.
func (m *Manager) AddPartyMember(ctx context.Context, chatID int64, persona int64, rawConfig string) (storage.PartyMember, error) {
	unlock := m.lockChat(chatID)
	defer unlock()
	if err := m.commitAllDraftGroupsLocked(ctx, chatID, true); err != nil {
		return storage.PartyMember{}, err
	}
	m.ClearQueued(chatID)
	if persona < 1 {
		return storage.PartyMember{}, fmt.Errorf("%w: party persona must be > 0", apperr.ErrValidation)
	}
	if err := m.validatePersona(ctx, persona); err != nil {
		return storage.PartyMember{}, err
	}
	cfg, err := normalizePartyConfig(rawConfig)
	if err != nil {
		return storage.PartyMember{}, err
	}
	next, err := m.store.NextPartyID(ctx, chatID)
	if err != nil {
		return storage.PartyMember{}, err
	}
	member := storage.PartyMember{ID: next, Persona: persona, Config: cfg}
	if err := m.store.PutPartyMember(ctx, chatID, member); err != nil {
		return storage.PartyMember{}, err
	}
	m.notify(chatID, scroll.Change{Kind: scroll.ChangeParty})
	return member, nil
}

// validatePersona checks a character reference when the character
// manager is wired (tests may run without it).
func (m *Manager) validatePersona(ctx context.Context, persona int64) error {
	if persona == 0 || m.characters == nil {
		return nil
	}
	if _, err := m.characters.Get(ctx, persona); err != nil {
		return fmt.Errorf("%w: character %d not found", apperr.ErrValidation, persona)
	}
	return nil
}

// normalizePartyConfig validates a raw JSON config blob and returns the
// compacted encoding ("" for an empty object). Unknown keys are
// preserved as a future escape hatch.
func normalizePartyConfig(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	var probe map[string]any
	if err := json.Unmarshal([]byte(raw), &probe); err != nil {
		return "", fmt.Errorf("%w: party config must be a JSON object", apperr.ErrValidation)
	}
	if err := validatePartyConfig(ParsePartyConfig(raw)); err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := json.Compact(&buf, []byte(raw)); err != nil {
		return "", fmt.Errorf("%w: party config must be a JSON object", apperr.ErrValidation)
	}
	if buf.String() == "{}" {
		return "", nil
	}
	return buf.String(), nil
}

// seedPartyRoster builds the roster rows for user.config.characters
// defaults. Missing names are skipped; the universe cast is NOT
// auto-seeded. Rows carry ID 0, assigned by storage inside the session
// transaction.
func (m *Manager) seedPartyRoster(ctx context.Context) ([]storage.PartyMember, error) {
	if m.characters == nil || m.users == nil {
		return nil, nil
	}
	profile, err := m.users.Get(ctx)
	if err != nil {
		return nil, err
	}
	names := stringList(profile.Config["characters"])
	if len(names) == 0 {
		return nil, nil
	}
	chars, err := m.characters.Resolve(ctx, names)
	if err != nil {
		return nil, err
	}
	out := make([]storage.PartyMember, 0, len(chars))
	for _, ch := range chars {
		if ch.Persona {
			continue
		}
		out = append(out, storage.PartyMember{Persona: ch.ID})
	}
	return out, nil
}

// stringList extracts a []string from an opaque config value.
func stringList(raw any) []string {
	switch v := raw.(type) {
	case []string:
		return v
	case []any:
		out := make([]string, 0, len(v))
		for _, item := range v {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	default:
		return nil
	}
}
