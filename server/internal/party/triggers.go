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
	triggerKeyword triggerKind = iota
	triggerTurn
	triggerProbability
)

// basisParty counts in rounds of the party. Only the world of a party chat
// takes it.
const basisParty = "party"

// OwnNameKeyword is the keyword that stands for the member's name in this chat.
const OwnNameKeyword = "{{self}}"

type parsedTrigger struct {
	kind     triggerKind
	keywords []string
	basis    string
	every    int
	chance   float64
	// byName is set where the own name was taken out of keywords.
	byName bool
}

// parseTriggerToken parses one frozen trigger grammar token:
//
//	keyword:<non-empty csv>
//	turn:(universe|round|any|party):<every>=1>
//	probability:<finite 0..1>
//
// Every turn is a cadence of 1. Unknown and malformed tokens error at write
// validation; stored ones are tolerated at eval time by returning false.
func parseTriggerToken(raw string) (parsedTrigger, error) {
	token := strings.TrimSpace(raw)
	if token == "" {
		return parsedTrigger{}, errors.New("empty token")
	}
	prefix, payload, _ := strings.Cut(token, ":")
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
	default:
		return parsedTrigger{}, fmt.Errorf("unknown trigger %q", prefix)
	}
}

// newMemberTriggers are the triggers a member joins with: every turn, counted in
// messages in a party chat and in story replies elsewhere, and its own name.
func newMemberTriggers(partyChat bool) []string {
	if partyChat {
		return []string{"turn:any:1", "keyword:" + OwnNameKeyword}
	}
	return []string{"turn:universe:1", "keyword:" + OwnNameKeyword}
}

func validateMemberTriggers(triggers []string) error {
	for _, token := range triggers {
		parsed, err := parseTriggerToken(token)
		if err != nil {
			return apperr.Validation("invalid party member", "triggers: "+token+": "+err.Error())
		}
		if parsed.basis == basisParty {
			return apperr.Validation("invalid party member", "triggers: "+token+": only the world counts in rounds of the party")
		}
	}
	return nil
}
