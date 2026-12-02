package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/user"
)

// Party text display surfaces.
const (
	PartyDisplayPanel     = "panel"
	PartyDisplayLastReply = "last-reply"
	PartyDisplayBoth      = "both"
)

// PartySettings is the effective party generation configuration.
type PartySettings struct {
	Enabled                     bool   `json:"enabled"`
	TriggerMode                 string `json:"trigger_mode"`
	PartyResponse               string `json:"party_response"`
	UniverseResponse            string `json:"universe_response"`
	Sort                        string `json:"sort"`
	GroupConnection             string `json:"group_connection"`
	ChainLimit                  int    `json:"chain_limit"`
	PartyResponseConnectionID   int64  `json:"party_response_connection"`
	PartyGenerationConnectionID int64  `json:"party_generation_connection"`
	// Display selects where party text is read: the party panel, the tail
	// (last-reply/history), or both.
	Display string `json:"display"`

	// PartyGeneration / UniverseGeneration hold the resolved generation
	// prompts (defaults + profile/chat appends).
	PartyGeneration    defaults.PartyGeneration    `json:"party_generation"`
	UniverseGeneration defaults.UniverseGeneration `json:"universe_generation"`
}

// PacingPatch overrides a pacing selection (nil = inherit).
type PacingPatch struct {
	Select []string `json:"select,omitempty"`
	Index  *int     `json:"index,omitempty"`
}

// PartyGenerationPatch replaces profile generation text and appends at the
// chat layer. Nil fields inherit; a present empty string disables the
// instruction at the profile layer.
type PartyGenerationPatch struct {
	Single                *string `json:"single,omitempty"`
	SingleSticky          *string `json:"single_sticky,omitempty"`
	Group                 *string `json:"group,omitempty"`
	GroupSticky           *string `json:"group_sticky,omitempty"`
	PostInstruct          *string `json:"post_instruct,omitempty"`
	PostInstructPiggyback *string `json:"post_instruct_piggyback,omitempty"`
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
	TriggerMode                 *string `json:"trigger_mode,omitempty"`
	PartyResponse               *string `json:"party_response,omitempty"`
	UniverseResponse            *string `json:"universe_response,omitempty"`
	Sort                        *string `json:"sort,omitempty"`
	GroupConnection             *string `json:"group_connection,omitempty"`
	ChainLimit                  *int    `json:"chain_limit,omitempty"`
	PartyResponseConnectionID   *int64  `json:"party_response_connection,omitempty"`
	PartyGenerationConnectionID *int64  `json:"party_generation_connection,omitempty"`
	Display                     *string `json:"display,omitempty"`

	PartyGeneration    *PartyGenerationPatch    `json:"party_generation,omitempty"`
	UniverseGeneration *UniverseGenerationPatch `json:"universe_generation,omitempty"`

	// Clear names override keys that should return to the inherited
	// value. It is consumed while merging the stored patch and is never
	// persisted as an override key.
	Clear []string `json:"clear,omitempty"`
}

// DefaultPartySettings is the built-in structural baseline. Prompt text
// is not a default here: base prompts come from the shipped defaults, a
// materialized profile value replaces them, and chat text appends.
func DefaultPartySettings() PartySettings {
	return PartySettings{
		Enabled:          true,
		TriggerMode:      PartyTriggerModeNormal,
		PartyResponse:    PartyResponseGrouped,
		UniverseResponse: UniverseResponseUser,
		Sort:             PartySortPosition,
		GroupConnection:  PartyConnParty,
		ChainLimit:       4,
		Display:          PartyDisplayBoth,
	}
}

// Validate checks the enum values + chain bounds.
func (s PartySettings) Validate() error {
	switch s.TriggerMode {
	case "", PartyTriggerModeNormal, PartyTriggerModeSticky:
	default:
		return fmt.Errorf("%w: trigger_mode %q must be normal|sticky", apperr.ErrValidation, s.TriggerMode)
	}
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
	// An empty display inherits the layer default (DefaultPartySettings sets
	// "both"); validating it here cannot mutate the receiver.
	switch s.Display {
	case "", PartyDisplayPanel, PartyDisplayLastReply, PartyDisplayBoth:
	default:
		return fmt.Errorf("%w: display %q must be panel|last-reply|both", apperr.ErrValidation, s.Display)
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

// Apply merges a sparse chat patch over a settings value. Structural fields
// replace; instruction text appends so a chat adds its own direction without
// dropping the inherited profile text.
func (s PartySettings) Apply(p *PartySettingsPatch) PartySettings {
	if p == nil {
		return s
	}
	s = s.applyStructure(p)
	s.PartyGeneration = applyPartyGeneration(s.PartyGeneration, p.PartyGeneration)
	s.UniverseGeneration = applyUniverseGeneration(s.UniverseGeneration, p.UniverseGeneration)
	return s
}

// applyProfile merges a materialized profile domain over the base. Generation
// text replaces instead of appending: user.config.<domain> is the full value
// at the profile layer, and a present empty string disables the instruction.
func (s PartySettings) applyProfile(p *PartySettingsPatch) PartySettings {
	if p == nil {
		return s
	}
	s = s.applyStructure(p)
	s.PartyGeneration = replacePartyGeneration(s.PartyGeneration, p.PartyGeneration)
	s.UniverseGeneration = replaceUniverseGeneration(s.UniverseGeneration, p.UniverseGeneration)
	return s
}

// applyStructure overlays the non-prompt fields shared by both layers.
func (s PartySettings) applyStructure(p *PartySettingsPatch) PartySettings {
	if p == nil {
		return s
	}
	if p.Enabled != nil {
		s.Enabled = *p.Enabled
	}
	if p.TriggerMode != nil && *p.TriggerMode != "" {
		s.TriggerMode = *p.TriggerMode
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
	// 0 is an explicit "use the chat connection" override; only a negative
	// value is invalid. Omitting the key (or listing it in Clear) inherits the
	// profile default.
	if p.PartyResponseConnectionID != nil && *p.PartyResponseConnectionID >= 0 {
		s.PartyResponseConnectionID = *p.PartyResponseConnectionID
	}
	if p.PartyGenerationConnectionID != nil && *p.PartyGenerationConnectionID >= 0 {
		s.PartyGenerationConnectionID = *p.PartyGenerationConnectionID
	}
	if p.Display != nil && *p.Display != "" {
		s.Display = *p.Display
	}
	return s
}

// applyPartyGeneration appends one layer of party-generation text.
func applyPartyGeneration(base defaults.PartyGeneration, p *PartyGenerationPatch) defaults.PartyGeneration {
	if p == nil {
		return base
	}
	base.Single = appendText(base.Single, p.Single)
	base.SingleSticky = appendText(base.SingleSticky, p.SingleSticky)
	base.Group = appendText(base.Group, p.Group)
	base.GroupSticky = appendText(base.GroupSticky, p.GroupSticky)
	base.PostInstruct = appendText(base.PostInstruct, p.PostInstruct)
	base.PostInstructPiggyback = appendText(base.PostInstructPiggyback, p.PostInstructPiggyback)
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

// replacePartyGeneration applies one materialized profile layer. Every field
// present in the stored object replaces the inherited value, including an
// explicit empty string; absent fields inherit.
func replacePartyGeneration(base defaults.PartyGeneration, p *PartyGenerationPatch) defaults.PartyGeneration {
	if p == nil {
		return base
	}
	replace := func(dst *string, value *string) {
		if value != nil {
			*dst = strings.TrimSpace(*value)
		}
	}
	replace(&base.Single, p.Single)
	replace(&base.SingleSticky, p.SingleSticky)
	replace(&base.Group, p.Group)
	replace(&base.GroupSticky, p.GroupSticky)
	replace(&base.PostInstruct, p.PostInstruct)
	replace(&base.PostInstructPiggyback, p.PostInstructPiggyback)
	return base
}

// replaceUniverseGeneration applies one materialized profile layer. Text,
// pacing, and the connection id replace when present; an explicit empty
// string disables that instruction.
func replaceUniverseGeneration(base defaults.UniverseGeneration, p *UniverseGenerationPatch) defaults.UniverseGeneration {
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
		if u.PostInstruct != nil {
			base.Party.PostInstruct = strings.TrimSpace(*u.PostInstruct)
		}
		if u.FinalInstruct != nil {
			base.Party.FinalInstruct = strings.TrimSpace(*u.FinalInstruct)
		}
		if u.Pacing != nil {
			if u.Pacing.Select != nil {
				base.Party.Pacing.Select = append([]string(nil), u.Pacing.Select...)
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
//	shipped defaults base -> materialized profile value (replaces text) ->
//	connection defaults -> chat appends
//
// Universe and character cards never contribute party prompt text.
var partySettingsLayer = settingsLayer[PartySettings, PartySettingsPatch]{
	profileKey: "party",
	chatKey:    chatsettings.Party,
	defaults: func(m *Manager) PartySettings {
		s := DefaultPartySettings()
		s.PartyGeneration = m.defaults.PartyGeneration
		s.UniverseGeneration = m.defaults.UniverseGeneration
		return s
	},
	apply:        func(s PartySettings, p *PartySettingsPatch) PartySettings { return s.Apply(p) },
	profileApply: func(s PartySettings, p *PartySettingsPatch) PartySettings { return s.applyProfile(p) },
	customize: func(ctx context.Context, m *Manager, settings map[string]string, profile *user.Profile, v PartySettings) PartySettings {
		if profile == nil {
			return v
		}
		// Generation text lives in the top-level user.config.party_generation
		// and user.config.universe_generation blocks, not under "party".
		// Those blocks are the current owner and replace the profile domain's
		// legacy nested value; they never append the same profile text twice.
		if raw, ok := profile.Config["party_generation"]; ok {
			v.PartyGeneration = replacePartyGeneration(v.PartyGeneration, decodeProfilePatch[PartyGenerationPatch](raw))
		}
		if raw, ok := profile.Config["universe_generation"]; ok {
			v.UniverseGeneration = replaceUniverseGeneration(v.UniverseGeneration, decodeProfilePatch[UniverseGenerationPatch](raw))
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

// ProfilePartySettings resolves the party layer without a chat override: the
// structural and generation values the Profile editor shows.
func (m *Manager) ProfilePartySettings(ctx context.Context) PartySettings {
	inherited, _ := partySettingsLayer.layers(ctx, m, nil)
	return inherited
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
