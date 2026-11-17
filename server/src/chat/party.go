// Party engine settings and roster helpers.
//
// Two chat-level generation settings (user defaults + per-chat override):
//
//	party_response    grouped | individual
//	universe_response user | grouped | individual
//
// Per-member config selects participation: enabled + concurrent triggers
// (turn counter, probability, single-turn keywords, toggled keywords) +
// connection/state. Legacy single-trigger fields remain readable.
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
)

// Party trigger types (legacy single-select shape; still read when a
// member has no concurrent trigger set).
const (
	PartyTriggerAlways      = "always"
	PartyTriggerProbability = "probability"
	PartyTriggerRoundRobin  = "round-robin"
	PartyTriggerKeyword     = "keyword"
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
	Trigger      string         `json:"trigger,omitempty"`
	Probability  float64        `json:"probability,omitempty"`
	Keywords     []string       `json:"keywords,omitempty"`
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
	if cfg.Enabled == nil && cfg.Trigger == "" && cfg.Probability == 0 &&
		len(cfg.Keywords) == 0 && cfg.Triggers == nil && cfg.ConnectionID == 0 && len(cfg.State) == 0 {
		return "", nil
	}
	b, err := json.Marshal(cfg)
	if err != nil {
		return "", fmt.Errorf("chat: party config: %w", err)
	}
	return string(b), nil
}

func validatePartyConfig(cfg PartyConfig) error {
	switch cfg.Trigger {
	case "", PartyTriggerAlways, PartyTriggerProbability, PartyTriggerRoundRobin, PartyTriggerKeyword:
	default:
		return fmt.Errorf("%w: party trigger %q must be always|probability|round-robin|keyword",
			apperr.ErrValidation, cfg.Trigger)
	}
	if cfg.Trigger == PartyTriggerProbability && (cfg.Probability < 0 || cfg.Probability > 1) {
		return fmt.Errorf("%w: probability trigger needs probability in 0..1", apperr.ErrValidation)
	}
	if cfg.Trigger == PartyTriggerKeyword && len(cfg.Keywords) == 0 {
		return fmt.Errorf("%w: keyword trigger needs keywords", apperr.ErrValidation)
	}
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
	PartySingleResponsePre      string `json:"party_single_response_pre"`
	PartySingleResponsePost     string `json:"party_single_response_post"`
	PartyGroupResponsePre       string `json:"party_group_response_pre"`
	PartyGroupResponsePost      string `json:"party_group_response_post"`
	PartyResponseConnectionID   int64  `json:"party_response_connection"`
	PartyGenerationConnectionID int64  `json:"party_generation_connection"`

	UniversePartyResponseMethod defaults.UniversePartyResponseMethod `json:"universe_party_response_method"`
	UniverseResponsePartyPacing defaults.Pacing                      `json:"universe_response_party_pacing"`
	UniverseUserResponsePre     string                               `json:"universe_user_response_pre"`
	UniverseUserResponsePost    string                               `json:"universe_user_response_post"`
	UniverseSinglePartyPre      string                               `json:"universe_singleparty_response_pre"`
	UniverseSinglePartyPost     string                               `json:"universe_singleparty_response_post"`
	UniverseGroupPartyPre       string                               `json:"universe_groupparty_response_pre"`
	UniverseGroupPartyPost      string                               `json:"universe_groupparty_response_post"`
}

// PacingPatch overrides a pacing selection (nil = inherit).
type PacingPatch struct {
	Select []string `json:"select,omitempty"`
	Index  *int     `json:"index,omitempty"`
}

// UniversePartyResponseMethodPatch overrides the response method.
type UniversePartyResponseMethodPatch struct {
	Specialized       *bool `json:"specialized,omitempty"`
	MaxHistoryContext *int  `json:"max_history_context,omitempty"`
}

// PartySettingsPatch is the override shape (nil = inherit).
type PartySettingsPatch struct {
	Enabled                     *bool   `json:"enabled,omitempty"`
	PartyResponse               *string `json:"party_response,omitempty"`
	UniverseResponse            *string `json:"universe_response,omitempty"`
	Sort                        *string `json:"sort,omitempty"`
	GroupConnection             *string `json:"group_connection,omitempty"`
	ChainLimit                  *int    `json:"chain_limit,omitempty"`
	PartySingleResponsePre      *string `json:"party_single_response_pre,omitempty"`
	PartySingleResponsePost     *string `json:"party_single_response_post,omitempty"`
	PartyGroupResponsePre       *string `json:"party_group_response_pre,omitempty"`
	PartyGroupResponsePost      *string `json:"party_group_response_post,omitempty"`
	PartyResponseConnectionID   *int64  `json:"party_response_connection,omitempty"`
	PartyGenerationConnectionID *int64  `json:"party_generation_connection,omitempty"`

	UniversePartyResponseMethod *UniversePartyResponseMethodPatch `json:"universe_party_response_method,omitempty"`
	UniverseResponsePartyPacing *PacingPatch                      `json:"universe_response_party_pacing,omitempty"`
	UniverseUserResponsePre     *string                           `json:"universe_user_response_pre,omitempty"`
	UniverseUserResponsePost    *string                           `json:"universe_user_response_post,omitempty"`
	UniverseSinglePartyPre      *string                           `json:"universe_singleparty_response_pre,omitempty"`
	UniverseSinglePartyPost     *string                           `json:"universe_singleparty_response_post,omitempty"`
	UniverseGroupPartyPre       *string                           `json:"universe_groupparty_response_pre,omitempty"`
	UniverseGroupPartyPost      *string                           `json:"universe_groupparty_response_post,omitempty"`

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
		Enabled:          true,
		PartyResponse:    PartyResponseGrouped,
		UniverseResponse: UniverseResponseUser,
		Sort:             PartySortPosition,
		GroupConnection:  PartyConnParty,
		ChainLimit:       4,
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
	if s.UniversePartyResponseMethod.MaxHistoryContext < 0 {
		return fmt.Errorf("%w: max_history_context must be >= 0", apperr.ErrValidation)
	}
	if s.UniverseResponsePartyPacing.Index < 0 {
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

// patchFromConfig reads user.config.party (map) into a patch.
func patchFromConfig(config map[string]any) *PartySettingsPatch {
	raw, ok := config["party"]
	if !ok || raw == nil {
		return nil
	}
	b, err := json.Marshal(raw)
	if err != nil {
		return nil
	}
	return ParsePartySettingsPatch(string(b))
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
	s.PartySingleResponsePre = appendText(s.PartySingleResponsePre, p.PartySingleResponsePre)
	s.PartySingleResponsePost = appendText(s.PartySingleResponsePost, p.PartySingleResponsePost)
	s.PartyGroupResponsePre = appendText(s.PartyGroupResponsePre, p.PartyGroupResponsePre)
	s.PartyGroupResponsePost = appendText(s.PartyGroupResponsePost, p.PartyGroupResponsePost)
	if p.PartyResponseConnectionID != nil && *p.PartyResponseConnectionID > 0 {
		s.PartyResponseConnectionID = *p.PartyResponseConnectionID
	}
	if p.PartyGenerationConnectionID != nil && *p.PartyGenerationConnectionID > 0 {
		s.PartyGenerationConnectionID = *p.PartyGenerationConnectionID
	}
	if p.UniversePartyResponseMethod != nil {
		if p.UniversePartyResponseMethod.Specialized != nil {
			s.UniversePartyResponseMethod.Specialized = *p.UniversePartyResponseMethod.Specialized
		}
		if p.UniversePartyResponseMethod.MaxHistoryContext != nil {
			s.UniversePartyResponseMethod.MaxHistoryContext = *p.UniversePartyResponseMethod.MaxHistoryContext
		}
	}
	if p.UniverseResponsePartyPacing != nil {
		if p.UniverseResponsePartyPacing.Select != nil {
			s.UniverseResponsePartyPacing.Select = p.UniverseResponsePartyPacing.Select
		}
		if p.UniverseResponsePartyPacing.Index != nil {
			s.UniverseResponsePartyPacing.Index = *p.UniverseResponsePartyPacing.Index
		}
	}
	s.UniverseUserResponsePre = appendText(s.UniverseUserResponsePre, p.UniverseUserResponsePre)
	s.UniverseUserResponsePost = appendText(s.UniverseUserResponsePost, p.UniverseUserResponsePost)
	s.UniverseSinglePartyPre = appendText(s.UniverseSinglePartyPre, p.UniverseSinglePartyPre)
	s.UniverseSinglePartyPost = appendText(s.UniverseSinglePartyPost, p.UniverseSinglePartyPost)
	s.UniverseGroupPartyPre = appendText(s.UniverseGroupPartyPre, p.UniverseGroupPartyPre)
	s.UniverseGroupPartyPost = appendText(s.UniverseGroupPartyPost, p.UniverseGroupPartyPost)
	return s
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

// basePartyPrompts returns the defaults.json base, with a minimal
// fallback so a manager built without SetDefaults still works.
func (m *Manager) basePartyPrompts() defaults.User {
	d := m.defaults
	if strings.TrimSpace(d.PartySingleResponsePre) == "" {
		d.PartySingleResponsePre = "You are {{party}}. Respond in character to the current scene."
	}
	if strings.TrimSpace(d.PartyGroupResponsePre) == "" {
		d.PartyGroupResponsePre = "You portray the characters listed in {{party}}. Give each character a distinct response."
	}
	if d.UniversePartyResponseMethod.MaxHistoryContext <= 0 {
		d.UniversePartyResponseMethod.MaxHistoryContext = 16000
	}
	if len(d.UniverseResponsePartyPacing.Select) == 0 {
		d.UniverseResponsePartyPacing.Select = []string{
			"Never advance the scene while responding.",
			"Allowed to advance the scene in a microbeat.",
			"Allowed to advance the scene in a beat.",
			"Allowed to advance the scene as a full turn.",
		}
	}
	if strings.TrimSpace(d.UniverseSinglePartyPre) == "" {
		d.UniverseSinglePartyPre = "{{party}} turn. Characters detail below."
	}
	if strings.TrimSpace(d.UniverseSinglePartyPost) == "" {
		d.UniverseSinglePartyPost = "Respond to the actions/dialog of {{party}}."
	}
	if strings.TrimSpace(d.UniverseGroupPartyPre) == "" {
		d.UniverseGroupPartyPre = "Group {{party}} turn. Characters detail below."
	}
	if strings.TrimSpace(d.UniverseGroupPartyPost) == "" {
		d.UniverseGroupPartyPost = "Group {{party}} turn. Respond to the actions/dialog of {{party}}."
	}
	return d
}

// EffectivePartySettings resolves:
//
//	defaults.json base -> user profile appends -> chat appends
//
// Universe and character cards never contribute party prompt text.
func (m *Manager) EffectivePartySettings(ctx context.Context, chatID int64) (PartySettings, error) {
	eff := DefaultPartySettings()
	base := m.basePartyPrompts()
	eff.PartySingleResponsePre = base.PartySingleResponsePre
	eff.PartySingleResponsePost = base.PartySingleResponsePost
	eff.PartyGroupResponsePre = base.PartyGroupResponsePre
	eff.PartyGroupResponsePost = base.PartyGroupResponsePost
	eff.UniversePartyResponseMethod = base.UniversePartyResponseMethod
	eff.UniverseResponsePartyPacing = base.UniverseResponsePartyPacing
	eff.UniverseUserResponsePre = base.UniverseUserResponsePre
	eff.UniverseUserResponsePost = base.UniverseUserResponsePost
	eff.UniverseSinglePartyPre = base.UniverseSinglePartyPre
	eff.UniverseSinglePartyPost = base.UniverseSinglePartyPost
	eff.UniverseGroupPartyPre = base.UniverseGroupPartyPre
	eff.UniverseGroupPartyPost = base.UniverseGroupPartyPost

	if m.users != nil {
		if profile, err := m.users.Get(ctx); err == nil {
			eff = eff.Apply(patchFromConfig(profile.Config))
			if resp, gen := connectionDefaults(profile.Config); resp > 0 || gen > 0 {
				if resp > 0 {
					eff.PartyResponseConnectionID = resp
				}
				if gen > 0 {
					eff.PartyGenerationConnectionID = gen
				}
			}
		}
	}
	settings, err := m.store.GetUniverseSettings(ctx, chatID)
	if err != nil {
		return PartySettings{}, err
	}
	eff = eff.Apply(ParsePartySettingsPatch(settings[SettingParty]))
	return eff, nil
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

// seedParty applies user.config.characters defaults to a new session.
// Missing names are skipped; the universe cast is NOT auto-seeded.
func (m *Manager) seedParty(ctx context.Context, chatID int64) error {
	if m.characters == nil || m.users == nil {
		return nil
	}
	profile, err := m.users.Get(ctx)
	if err != nil {
		return err
	}
	names := stringList(profile.Config["characters"])
	if len(names) == 0 {
		return nil
	}
	chars, err := m.characters.Resolve(ctx, names)
	if err != nil {
		return err
	}
	next := int64(1)
	for _, ch := range chars {
		if ch.Persona {
			continue
		}
		if err := m.store.PutPartyMember(ctx, chatID, storage.PartyMember{
			ID: next, Persona: ch.ID,
		}); err != nil {
			return err
		}
		next++
	}
	return nil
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
