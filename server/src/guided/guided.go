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
	"sort"
	"strings"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/defaults"
	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/universe"
)

// Kind is the guided draft surface being generated.
type Kind string

const (
	KindUniverse  Kind = "universe"
	KindCharacter Kind = "character"
	KindScenario  Kind = "scenario"
)

// Result is one validated draft. Exactly one of Universe/Character/Scenario
// is set.
type Result struct {
	Kind      Kind                 `json:"kind"`
	Name      string               `json:"name"`
	Universe  *universe.Universe   `json:"universe,omitempty"`
	Character *character.Character `json:"character,omitempty"`
	Scenario  *universe.Scenario   `json:"scenario,omitempty"`
}

// ScenarioSource is the current card context for a scenario draft. The client
// applies the Include Lore/Include Characters toggles and samples the example
// scenarios; the server formats exactly what it receives so the token preview
// and the generation request cannot drift.
type ScenarioSource struct {
	Universe          ScenarioUniverse          `json:"universe"`
	Lore              map[string]lorebooks.Spec `json:"lore,omitempty"`
	Characters        []universe.CharacterCard  `json:"characters,omitempty"`
	Examples          []universe.Scenario       `json:"examples,omitempty"`
	TakenNames        []string                  `json:"taken_names,omitempty"`
	IncludeLore       bool                      `json:"include_lore,omitempty"`
	IncludeCharacters bool                      `json:"include_characters,omitempty"`
}

// ScenarioUniverse is the card-level context sent to the scenario prompt.
type ScenarioUniverse struct {
	Name             string                    `json:"name"`
	Note             string                    `json:"note,omitempty"`
	Tags             []string                  `json:"tags,omitempty"`
	Example          string                    `json:"example,omitempty"`
	PartyExample     string                    `json:"party_example,omitempty"`
	Instructions     []universe.InstructionSet `json:"instructions,omitempty"`
	PostInstructions []universe.InstructionSet `json:"post_instructions,omitempty"`
}

// ParseKind validates a requested kind.
func ParseKind(raw string) (Kind, error) {
	switch Kind(strings.ToLower(strings.TrimSpace(raw))) {
	case KindUniverse:
		return KindUniverse, nil
	case KindCharacter:
		return KindCharacter, nil
	case KindScenario:
		return KindScenario, nil
	default:
		return "", fmt.Errorf("%w: kind must be universe, character, or scenario", apperr.ErrValidation)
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

// BuildScenario composes the system and user messages for one scenario draft.
// The order is deliberate: purpose/frame, reference data, schematic, brief,
// closing purpose.
func BuildScenario(input string, prompt defaults.GuidedPrompt, source ScenarioSource) ([]api.Message, error) {
	input = strings.TrimSpace(input)
	if input == "" {
		return nil, fmt.Errorf("%w: describe the scenario you want", apperr.ErrValidation)
	}
	if strings.TrimSpace(prompt.System) == "" || strings.TrimSpace(prompt.Schema) == "" {
		return nil, fmt.Errorf("%w: guided scenario prompts are not configured", apperr.ErrNotConfigured)
	}
	var b strings.Builder
	b.WriteString("## Reference: Universe\n\n")
	writeScenarioUniverse(&b, source.Universe)
	if len(source.Lore) > 0 {
		b.WriteString("\n## Reference: Lore\n\n")
		writeScenarioLore(&b, source.Lore)
	}
	if len(source.Characters) > 0 {
		b.WriteString("\n## Reference: Characters\n\n")
		writeScenarioCharacters(&b, source.Characters)
	}
	if len(source.Examples) > 0 {
		b.WriteString("\n## Reference: Example scenarios\n\n")
		writeScenarioExamples(&b, source.Examples)
	}
	b.WriteString("\n## Scenario schematic\n\n")
	b.WriteString(strings.TrimSpace(prompt.Schema))
	b.WriteString("\n\n## User brief\n\n")
	b.WriteString(input)
	closing := strings.TrimSpace(prompt.User)
	if strings.Contains(closing, "{{input}}") {
		closing = strings.ReplaceAll(closing, "{{input}}", input)
	}
	if closing != "" {
		b.WriteString("\n\n")
		b.WriteString(closing)
	}
	return []api.Message{
		{Role: "system", Content: strings.TrimSpace(prompt.System)},
		{Role: "user", Content: strings.TrimSpace(b.String())},
	}, nil
}

func writeScenarioUniverse(b *strings.Builder, u ScenarioUniverse) {
	name := strings.TrimSpace(identity.DisplayName(u.Name))
	if name == "" {
		name = strings.TrimSpace(u.Name)
	}
	if name == "" {
		name = "(unnamed universe)"
	}
	fmt.Fprintf(b, "Name: %s\n", name)
	if note := strings.TrimSpace(u.Note); note != "" {
		fmt.Fprintf(b, "Note (authoring metadata): %s\n", note)
	}
	if len(u.Tags) > 0 {
		fmt.Fprintf(b, "Tags: %s\n", strings.Join(u.Tags, ", "))
	}
	if example := strings.TrimSpace(u.Example); example != "" {
		fmt.Fprintf(b, "\n### Universe example\n%s\n", example)
	}
	if party := strings.TrimSpace(u.PartyExample); party != "" {
		fmt.Fprintf(b, "\n### Party example\n%s\n", party)
	}
	b.WriteString("\n### Base instruction sets\n")
	if len(u.Instructions) == 0 {
		b.WriteString("(none provided)\n")
	}
	for _, set := range u.Instructions {
		fmt.Fprintf(b, "\n#### %s\n", strings.TrimSpace(set.Name))
		if note := strings.TrimSpace(set.Note); note != "" {
			fmt.Fprintf(b, "Metadata: %s\n", note)
		}
		if text := strings.TrimSpace(set.Instructions); text != "" {
			fmt.Fprintf(b, "%s\n", text)
		}
	}
	b.WriteString("\n### Post instructions\n")
	if len(u.PostInstructions) == 0 {
		b.WriteString("(none provided)\n")
	}
	for _, set := range u.PostInstructions {
		fmt.Fprintf(b, "\n#### %s\n", strings.TrimSpace(set.Name))
		if note := strings.TrimSpace(set.Note); note != "" {
			fmt.Fprintf(b, "Metadata: %s\n", note)
		}
		if text := strings.TrimSpace(set.Instructions); text != "" {
			fmt.Fprintf(b, "%s\n", text)
		}
	}
}

func writeScenarioLore(b *strings.Builder, lore map[string]lorebooks.Spec) {
	names := make([]string, 0, len(lore))
	for name := range lore {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		spec := lore[name]
		if spec.Enabled != nil && !*spec.Enabled {
			continue
		}
		desc := strings.TrimSpace(spec.Description)
		if desc == "" {
			continue
		}
		fmt.Fprintf(b, "\n### %s\n%s\n", name, desc)
		_, _, keyword, _ := spec.MatchParts()
		if keyword != nil && len(keyword.List) > 0 {
			fmt.Fprintf(b, "Keywords: %s\n", strings.Join(keyword.List, ", "))
		}
	}
}

func writeScenarioCharacters(b *strings.Builder, characters []universe.CharacterCard) {
	for _, c := range characters {
		name := strings.TrimSpace(identity.DisplayName(c.Name))
		if name == "" {
			name = strings.TrimSpace(c.Name)
		}
		if name == "" {
			continue
		}
		fmt.Fprintf(b, "\n### %s\n", name)
		if note := strings.TrimSpace(c.Note); note != "" {
			fmt.Fprintf(b, "Metadata: %s\n", note)
		}
		if personality := strings.TrimSpace(c.Personality); personality != "" {
			fmt.Fprintf(b, "Personality: %s\n", personality)
		}
		if example := strings.TrimSpace(c.Example); example != "" {
			fmt.Fprintf(b, "Example: %s\n", example)
		}
		if desc := strings.TrimSpace(c.Description.Content); desc != "" {
			fmt.Fprintf(b, "Description:\n%s\n", desc)
		}
		if notes := strings.TrimSpace(c.Notes.Content); notes != "" {
			fmt.Fprintf(b, "Notes:\n%s\n", notes)
		}
		if len(c.Entries) > 0 {
			names := make([]string, 0, len(c.Entries))
			for entry := range c.Entries {
				names = append(names, entry)
			}
			sort.Strings(names)
			for _, entry := range names {
				spec := c.Entries[entry]
				if spec.Enabled != nil && !*spec.Enabled {
					continue
				}
				if desc := strings.TrimSpace(spec.Description); desc != "" {
					fmt.Fprintf(b, "\nEntry %s: %s\n", entry, desc)
				}
			}
		}
	}
}

func writeScenarioExamples(b *strings.Builder, examples []universe.Scenario) {
	if len(examples) > 3 {
		examples = examples[:3]
	}
	for _, sc := range examples {
		name := strings.TrimSpace(sc.Name)
		if name == "" {
			name = "(unnamed scenario)"
		}
		fmt.Fprintf(b, "\n### %s\n", name)
		if note := strings.TrimSpace(sc.Note); note != "" {
			fmt.Fprintf(b, "Note (authoring metadata): %s\n", note)
		}
		if text := strings.TrimSpace(sc.Instruction); text != "" {
			fmt.Fprintf(b, "Instruction:\n%s\n", text)
		}
		if text := strings.TrimSpace(sc.PostInstruction); text != "" {
			fmt.Fprintf(b, "Post instruction:\n%s\n", text)
		}
		if style := strings.TrimSpace(sc.ImageStyle); style != "" {
			fmt.Fprintf(b, "Image style: %s\n", style)
		}
		if len(sc.FirstMessages) > 0 {
			b.WriteString("First messages:\n")
			for i, message := range sc.FirstMessages {
				fmt.Fprintf(b, "%d. %s\n", i+1, strings.TrimSpace(message))
			}
		}
	}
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
	case KindScenario:
		return ParseScenario(text, nil)
	default:
		return Result{}, fmt.Errorf("%w: unknown kind %q", apperr.ErrValidation, kind)
	}
}

// ParseScenario validates one scenario draft. `takenNames` (from the current
// card) is used only for collision checks and never enters the prompt.
func ParseScenario(text string, takenNames []string) (Result, error) {
	raw, err := ExtractJSON(text)
	if err != nil {
		return Result{}, err
	}
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	var sc universe.Scenario
	if err := json.Unmarshal(expanded, &sc); err != nil {
		return Result{}, fmt.Errorf("%w: invalid scenario JSON: %v", apperr.ErrValidation, err)
	}
	sc.Name = strings.TrimSpace(sc.Name)
	if sc.Name == "" {
		return Result{}, fmt.Errorf("%w: scenario name is empty", apperr.ErrValidation)
	}
	taken := make(map[string]bool, len(takenNames))
	for _, name := range takenNames {
		if name = strings.TrimSpace(name); name != "" {
			taken[name] = true
		}
	}
	if taken[sc.Name] {
		return Result{}, fmt.Errorf("%w: scenario name %q is already used in this universe", apperr.ErrValidation, sc.Name)
	}
	messages := sc.FirstMessages[:0]
	for _, message := range sc.FirstMessages {
		if message = strings.TrimSpace(message); message != "" {
			messages = append(messages, message)
		}
	}
	sc.FirstMessages = messages
	if len(sc.FirstMessages) == 0 {
		return Result{}, fmt.Errorf("%w: scenario needs at least one first message", apperr.ErrValidation)
	}
	return Result{Kind: KindScenario, Name: sc.Name, Scenario: &sc}, nil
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
			// Card JSON may use the shipped <<< text-block convention.
			if expanded, err := jsonc.Expand(raw); err == nil && json.Valid(expanded) {
				return expanded, nil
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
	for i := 0; i < len(s); i++ {
		c := s[i]
		if inString {
			switch {
			case escaped:
				escaped = false
			case c == '\\':
				escaped = true
			case c == '"':
				inString = false
			}
			continue
		}
		// A shipped <<< text block may contain braces, quotes, or prose.
		// Skip it while locating the object; jsonc.Expand handles it later.
		if strings.HasPrefix(s[i:], "<<<") {
			end := strings.Index(s[i+3:], ">>>")
			if end < 0 {
				return 0, false
			}
			i += 3 + end + 2
			continue
		}
		switch c {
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
