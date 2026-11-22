// Package guided builds and validates the LLM card-generation prompts.
//
// Two consumers share it: universe drafts and character drafts. The shipped
// design brief and JSON schema live in defaults (user.guided); this package
// only composes the messages and parses/validates the model's JSON through
// the same contracts the editors save through.
package guided

import (
	"encoding/json"
	"fmt"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/universe"
)

// Kind is the card surface being generated.
type Kind string

const (
	KindUniverse  Kind = "universe"
	KindCharacter Kind = "character"
)

// Result is one validated draft. Exactly one of Universe/Character is set.
type Result struct {
	Kind      Kind                 `json:"kind"`
	Name      string               `json:"name"`
	Universe  *universe.Universe   `json:"universe,omitempty"`
	Character *character.Character `json:"character,omitempty"`
}

// ParseKind validates a requested kind.
func ParseKind(raw string) (Kind, error) {
	switch Kind(strings.ToLower(strings.TrimSpace(raw))) {
	case KindUniverse:
		return KindUniverse, nil
	case KindCharacter:
		return KindCharacter, nil
	default:
		return "", fmt.Errorf("%w: kind must be universe or character", apperr.ErrValidation)
	}
}

// Build composes the system and user messages for one generation. The design
// brief (System) and output schema travel together so behavior and shape
// cannot drift.
func Build(kind Kind, input string, prompt defaults.GuidedPrompt) ([]api.Message, error) {
	input = strings.TrimSpace(input)
	if input == "" {
		return nil, fmt.Errorf("%w: describe what you want to create", apperr.ErrValidation)
	}
	if strings.TrimSpace(prompt.System) == "" || strings.TrimSpace(prompt.Schema) == "" {
		return nil, fmt.Errorf("%w: guided prompts are not configured", apperr.ErrNotConfigured)
	}
	user := strings.TrimSpace(prompt.User)
	if strings.Contains(user, "{{input}}") {
		user = strings.ReplaceAll(user, "{{input}}", input)
	} else if user == "" {
		user = input
	} else {
		user += "\n\n" + input
	}
	return []api.Message{
		{Role: "system", Content: strings.TrimSpace(prompt.System) + "\n\n--- Output shape ---\n\n" + strings.TrimSpace(prompt.Schema)},
		{Role: "user", Content: user},
	}, nil
}

// Parse validates the model's text into a draft. A parse failure is a
// validation error: the reply never becomes a half-valid card.
func Parse(kind Kind, text string) (Result, error) {
	raw, err := ExtractJSON(text)
	if err != nil {
		return Result{}, err
	}
	switch kind {
	case KindUniverse:
		card, err := universe.ParseUniverse(raw)
		if err != nil {
			return Result{}, err
		}
		card.Name = identity.DisplayName(strings.TrimSpace(card.Name))
		if card.Name == "" {
			return Result{}, fmt.Errorf("%w: card name is empty", apperr.ErrValidation)
		}
		card.Images = nil
		card.Characters = nil
		return Result{Kind: kind, Name: card.Name, Universe: card}, nil
	case KindCharacter:
		sheet, err := character.ParseSheet(raw)
		if err != nil {
			return Result{}, err
		}
		sheet.Name = identity.DisplayName(strings.TrimSpace(sheet.Name))
		if sheet.Name == "" {
			return Result{}, fmt.Errorf("%w: character name is empty", apperr.ErrValidation)
		}
		// A generated sheet is a draft, not an imported entity.
		sheet.ID = 0
		sheet.Source = ""
		sheet.SourceKey = ""
		sheet.CreatedAt = 0
		sheet.UpdatedAt = 0
		sheet.Created = ""
		sheet.Images = nil
		return Result{Kind: kind, Name: sheet.Name, Character: &sheet}, nil
	default:
		return Result{}, fmt.Errorf("%w: unknown kind %q", apperr.ErrValidation, kind)
	}
}

// ExtractJSON returns the first balanced JSON object in text, ignoring
// markdown fences, preambles, and trailing commentary. A preamble that
// contains braces is skipped until a balanced object actually parses.
func ExtractJSON(text string) ([]byte, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, fmt.Errorf("%w: the model returned no text", apperr.ErrValidation)
	}
	for offset := 0; offset < len(text); {
		i := strings.IndexByte(text[offset:], '{')
		if i < 0 {
			break
		}
		offset += i
		if end, ok := matchingBrace(text[offset:]); ok {
			raw := []byte(text[offset : offset+end+1])
			if json.Valid(raw) {
				return raw, nil
			}
		}
		offset++
	}
	if strings.IndexByte(text, '{') < 0 {
		return nil, fmt.Errorf("%w: the model returned no JSON object", apperr.ErrValidation)
	}
	return nil, fmt.Errorf("%w: the model returned invalid JSON", apperr.ErrValidation)
}

// matchingBrace returns the index of the closing brace for the object at
// s[0], tracking strings and escapes so braces in prose cannot unbalance it.
func matchingBrace(s string) (int, bool) {
	depth := 0
	inString := false
	escaped := false
	for i, r := range s {
		if inString {
			switch {
			case escaped:
				escaped = false
			case r == '\\':
				escaped = true
			case r == '"':
				inString = false
			}
			continue
		}
		switch r {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return i, true
			}
		}
	}
	return 0, false
}
