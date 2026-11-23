package chat

import (
	"encoding/json"
	"fmt"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/chatsettings"
)

// Party turn-counter bases: what counts as a turn.
const (
	PartyTurnBasisUniverse = "universe"
	PartyTurnBasisRound    = "round"
	PartyTurnBasisAny      = "any"
)

// Party trigger modes. Normal keeps every trigger independent and has no
// onstage/offstage state. Sticky makes presence a scene variable: keyword
// matches bring a member back onstage, and turn-counter/probability triggers
// only fire while the member is onstage.
const (
	PartyTriggerModeNormal = "normal"
	PartyTriggerModeSticky = "sticky"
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
