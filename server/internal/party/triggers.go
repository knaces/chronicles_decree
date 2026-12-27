package party

import (
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"

	"chronicles-decree/server/internal/apperr"
)

type triggerKind int

const (
	triggerLabel triggerKind = iota
	triggerAlways
	triggerKeyword
	triggerTurn
	triggerProbability
	triggerToggle
)

// basisParty counts in rounds of the party. Only the world of a party chat
// takes it.
const basisParty = "party"

type parsedTrigger struct {
	kind     triggerKind
	label    string
	keywords []string
	basis    string
	every    int
	chance   float64
	toggle   string
}

// parseTriggerToken parses one frozen trigger grammar token:
//
//	always
//	keyword:<non-empty csv>
//	turn:(universe|round|any|party):<every>=1>
//	probability:<finite 0..1>
//	toggle:<declared toggle name>
//	<unprefixed active label>
//
// An unprefixed token (no colon) is an active-label match against
// TriggerContext.Active. Unknown colon prefixes and malformed payloads error at
// write validation; stored legacy malformed tokens are tolerated at eval time
// by returning false.
func parseTriggerToken(raw string) (parsedTrigger, error) {
	token := strings.TrimSpace(raw)
	if token == "" {
		return parsedTrigger{}, errors.New("empty token")
	}
	if token == "always" {
		return parsedTrigger{kind: triggerAlways}, nil
	}
	idx := strings.Index(token, ":")
	if idx < 0 {
		return parsedTrigger{kind: triggerLabel, label: token}, nil
	}
	prefix := token[:idx]
	payload := token[idx+1:]
	switch prefix {
	case "keyword":
		parts := strings.Split(payload, ",")
		keywords := make([]string, 0, len(parts))
		for _, part := range parts {
			kw := strings.TrimSpace(part)
			if kw == "" {
				return parsedTrigger{}, errors.New("keyword list requires non-empty entries")
			}
			keywords = append(keywords, kw)
		}
		if len(keywords) == 0 {
			return parsedTrigger{}, errors.New("keyword list requires at least one keyword")
		}
		return parsedTrigger{kind: triggerKeyword, keywords: keywords}, nil
	case "turn":
		parts := strings.Split(payload, ":")
		if len(parts) != 2 {
			return parsedTrigger{}, errors.New("turn requires <basis>:<every>")
		}
		basis := strings.TrimSpace(parts[0])
		switch basis {
		case "universe", "round", "any", basisParty:
		default:
			return parsedTrigger{}, errors.New("turn basis must be universe, round, any, or party")
		}
		every, err := strconv.Atoi(strings.TrimSpace(parts[1]))
		if err != nil || every < 1 {
			return parsedTrigger{}, errors.New("turn interval must be an integer >= 1")
		}
		return parsedTrigger{kind: triggerTurn, basis: basis, every: every}, nil
	case "probability":
		rest := strings.TrimSpace(payload)
		chance, err := strconv.ParseFloat(rest, 64)
		if err != nil || math.IsNaN(chance) || math.IsInf(chance, 0) || chance < 0 || chance > 1 {
			return parsedTrigger{}, errors.New("probability must be a finite number in 0..1")
		}
		return parsedTrigger{kind: triggerProbability, chance: chance}, nil
	case "toggle":
		name := strings.TrimSpace(payload)
		if name == "" {
			return parsedTrigger{}, errors.New("toggle name is required")
		}
		return parsedTrigger{kind: triggerToggle, toggle: name}, nil
	default:
		return parsedTrigger{}, fmt.Errorf("unknown trigger prefix %q", prefix)
	}
}

func validateMemberTriggers(triggers []string, toggles map[string]bool) error {
	for _, token := range triggers {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			return apperr.Validation("invalid party member", "triggers: "+token+": "+err.Error())
		}
		if parsed.basis == basisParty {
			return apperr.Validation("invalid party member", "triggers: "+token+": only the world counts in rounds of the party")
		}
		if parsed.kind == triggerToggle {
			if _, ok := toggles[parsed.toggle]; !ok {
				return apperr.Validation("invalid party member", "triggers: undeclared toggle "+parsed.toggle)
			}
		}
	}
	return nil
}
