// Package guided builds and validates the LLM card-generation prompts.
//
// Each guided scope (universe, scenario, greeting) is a separate artifact: a
// template document rendered from source data, plus an output schema. The
// template text and schema live in defaults and are profile-editable; this
// package only resolves the variables/flags, renders the messages, and parses
// the model's JSON through the same contracts the editors save through.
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
	"chronicles-decree/server/src/texttemplate"
	"chronicles-decree/server/src/universe"
)

// Kind is the guided draft surface being generated.
type Kind string

const (
	KindUniverse  Kind = "universe"
	KindCharacter Kind = "character"
	KindScenario  Kind = "scenario"
	KindGreeting  Kind = "greeting"
)

// runtimeMacros are roleplay macros that may appear literally in template prose
// and reference text. The renderer leaves them untouched.
var runtimeMacros = []string{
	"user", "self", "party", "universe", "allparty", "allnotuser", "firstnotuser", "image_model",
}

// Result is one validated draft. Exactly one payload field is set.
type Result struct {
	Kind      Kind                 `json:"kind"`
	Name      string               `json:"name,omitempty"`
	Universe  *universe.Universe   `json:"universe,omitempty"`
	Character *character.Character `json:"character,omitempty"`
	Scenario  *universe.Scenario   `json:"scenario,omitempty"`
	Greetings []string             `json:"greetings,omitempty"`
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
	// OmitGreetings asks for the scenario shape only; the greeting scope fills
	// first_messages afterwards. Zero value includes them.
	OmitGreetings bool `json:"omit_greetings,omitempty"`
}

// GreetingSource is the context for one greeting set.
type GreetingSource struct {
	Universe          ScenarioUniverse          `json:"universe"`
	Scenario          *universe.Scenario        `json:"scenario"`
	Lore              map[string]lorebooks.Spec `json:"lore,omitempty"`
	Characters        []universe.CharacterCard  `json:"characters,omitempty"`
	Existing          []string                  `json:"existing,omitempty"`
	IncludeLore       bool                      `json:"include_lore,omitempty"`
	IncludeCharacters bool                      `json:"include_characters,omitempty"`
}

// ScenarioUniverse is the card-level context sent to the scenario and greeting
// templates.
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
	case KindGreeting:
		return KindGreeting, nil
	default:
		return "", fmt.Errorf("%w: kind must be universe, character, scenario, or greeting", apperr.ErrValidation)
	}
}

// Reserve is the completion reserve for one scope, used by both the request and
// the payload fit check.
func Reserve(kind Kind) int {
	if kind == KindGreeting {
		return 1024
	}
	return 4096
}

// Build composes the system and user messages for a scope that needs no card
// references. Character keeps the older System/Schema/User shape.
func Build(kind Kind, input string, prompt defaults.GuidedPrompt) ([]api.Message, error) {
	switch kind {
	case KindUniverse:
		vars := map[string]string{
			"universe_schema": prompt.Schema,
			"schema":          prompt.Schema,
		}
		return render(input, prompt, vars, map[string]bool{})
	case KindCharacter:
		return buildLegacy(input, prompt)
	default:
		return nil, fmt.Errorf("%w: %s drafts need their scope references", apperr.ErrValidation, kind)
	}
}

// BuildScenario composes the messages for one scenario draft.
func BuildScenario(input string, prompt defaults.GuidedPrompt, source ScenarioSource) ([]api.Message, error) {
	vars, flags := scenarioVariables(prompt, source)
	return render(input, prompt, vars, flags)
}

// BuildGreeting composes the messages for one greeting set. An empty request is
// allowed; the opening set is self-contained.
func BuildGreeting(input string, prompt defaults.GuidedPrompt, source GreetingSource) ([]api.Message, error) {
	if strings.TrimSpace(input) == "" {
		input = "Write the opening greetings for this scenario."
	}
	vars, flags := greetingVariables(prompt, source)
	return render(input, prompt, vars, flags)
}

// buildLegacy keeps the character surface on the original System + Schema /
// User split.
func buildLegacy(input string, prompt defaults.GuidedPrompt) ([]api.Message, error) {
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

// render applies one template. The schema must be present so a stale profile
// copy cannot silently generate without an output shape.
func render(input string, prompt defaults.GuidedPrompt, vars map[string]string, flags map[string]bool) ([]api.Message, error) {
	input = strings.TrimSpace(input)
	if input == "" {
		return nil, fmt.Errorf("%w: describe what you want to create", apperr.ErrValidation)
	}
	if strings.TrimSpace(prompt.Template) == "" || strings.TrimSpace(prompt.Schema) == "" {
		return nil, fmt.Errorf("%w: guided prompts are not configured", apperr.ErrNotConfigured)
	}
	system, user, err := texttemplate.Render(prompt.Template, texttemplate.Options{
		Vars:         vars,
		Flags:        flags,
		Passthrough:  runtimeMacros,
		Request:      input,
		RequireSplit: true,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: guided template: %v", apperr.ErrValidation, err)
	}
	messages := make([]api.Message, 0, 2)
	if system != "" {
		messages = append(messages, api.Message{Role: "system", Content: system})
	}
	if user != "" {
		messages = append(messages, api.Message{Role: "user", Content: user})
	}
	return messages, nil
}

func scenarioVariables(prompt defaults.GuidedPrompt, source ScenarioSource) (map[string]string, map[string]bool) {
	vars := map[string]string{
		"METADATA":        formatMetadata(source.Universe),
		"INSTRUCTIONS":    formatInstructions(source.Universe),
		"LORE":            "",
		"CHARACTERS":      "",
		"EXAMPLES":        "",
		"scenario_schema": prompt.Schema,
		"schema":          prompt.Schema,
	}
	flags := map[string]bool{
		"UR":        true,
		"L":         false,
		"C":         false,
		"EXAMPLE":   false,
		"GREETINGS": !source.OmitGreetings,
	}
	if source.IncludeLore {
		if lore := formatLore(source.Lore); lore != "" {
			vars["LORE"] = lore
			flags["L"] = true
		}
	}
	if source.IncludeCharacters {
		if cast := formatCharacters(source.Characters); cast != "" {
			vars["CHARACTERS"] = cast
			flags["C"] = true
		}
	}
	if examples := formatExamples(source.Examples); examples != "" {
		vars["EXAMPLES"] = examples
		flags["EXAMPLE"] = true
	}
	return vars, flags
}

func greetingVariables(prompt defaults.GuidedPrompt, source GreetingSource) (map[string]string, map[string]bool) {
	vars := map[string]string{
		"METADATA":           formatMetadata(source.Universe),
		"INSTRUCTIONS":       formatInstructions(source.Universe),
		"LORE":               "",
		"CHARACTERS":         "",
		"SCENARIO":           formatScenario(source.Scenario),
		"EXISTING_GREETINGS": "",
		"greeting_schema":    prompt.Schema,
		"schema":             prompt.Schema,
	}
	flags := map[string]bool{
		"UR":        true,
		"L":         false,
		"C":         false,
		"EXISTING":  len(source.Existing) > 0,
		"GREETINGS": true,
	}
	if source.IncludeLore {
		if lore := formatLore(source.Lore); lore != "" {
			vars["LORE"] = lore
			flags["L"] = true
		}
	}
	if source.IncludeCharacters {
		if cast := formatCharacters(source.Characters); cast != "" {
			vars["CHARACTERS"] = cast
			flags["C"] = true
		}
	}
	if len(source.Existing) > 0 {
		if existing := formatGreetings(source.Existing); existing != "" {
			vars["EXISTING_GREETINGS"] = existing
		}
	}
	return vars, flags
}

func formatMetadata(u ScenarioUniverse) string {
	name := strings.TrimSpace(identity.DisplayName(u.Name))
	if name == "" {
		name = strings.TrimSpace(u.Name)
	}
	if name == "" {
		name = "(unnamed universe)"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Name: %s\n", name)
	if note := strings.TrimSpace(u.Note); note != "" {
		fmt.Fprintf(&b, "Note (authoring metadata): %s\n", note)
	}
	if len(u.Tags) > 0 {
		fmt.Fprintf(&b, "Tags: %s\n", strings.Join(u.Tags, ", "))
	}
	return strings.TrimSpace(b.String())
}

func formatInstructions(u ScenarioUniverse) string {
	var b strings.Builder
	b.WriteString("### Base instruction sets\n")
	if len(u.Instructions) == 0 {
		b.WriteString("(none provided)\n")
	}
	for _, set := range u.Instructions {
		fmt.Fprintf(&b, "\n#### %s\n", strings.TrimSpace(set.Name))
		if note := strings.TrimSpace(set.Note); note != "" {
			fmt.Fprintf(&b, "Metadata: %s\n", note)
		}
		if text := strings.TrimSpace(set.Instructions); text != "" {
			fmt.Fprintf(&b, "%s\n", text)
		}
	}
	b.WriteString("\n### Post instructions\n")
	if len(u.PostInstructions) == 0 {
		b.WriteString("(none provided)\n")
	}
	for _, set := range u.PostInstructions {
		fmt.Fprintf(&b, "\n#### %s\n", strings.TrimSpace(set.Name))
		if note := strings.TrimSpace(set.Note); note != "" {
			fmt.Fprintf(&b, "Metadata: %s\n", note)
		}
		if text := strings.TrimSpace(set.Instructions); text != "" {
			fmt.Fprintf(&b, "%s\n", text)
		}
	}
	if example := strings.TrimSpace(u.Example); example != "" {
		fmt.Fprintf(&b, "\n### Universe example\n%s\n", example)
	}
	if party := strings.TrimSpace(u.PartyExample); party != "" {
		fmt.Fprintf(&b, "\n### Party example\n%s\n", party)
	}
	return strings.TrimSpace(b.String())
}

func formatLore(lore map[string]lorebooks.Spec) string {
	names := make([]string, 0, len(lore))
	for name := range lore {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		spec := lore[name]
		if spec.Enabled != nil && !*spec.Enabled {
			continue
		}
		desc := strings.TrimSpace(spec.Description)
		if desc == "" {
			continue
		}
		fmt.Fprintf(&b, "\n### %s\n%s\n", name, desc)
		_, _, keyword, _ := spec.MatchParts()
		if keyword != nil && len(keyword.List) > 0 {
			fmt.Fprintf(&b, "Keywords: %s\n", strings.Join(keyword.List, ", "))
		}
	}
	return strings.TrimSpace(b.String())
}

func formatCharacters(characters []universe.CharacterCard) string {
	var b strings.Builder
	for _, c := range characters {
		name := strings.TrimSpace(identity.DisplayName(c.Name))
		if name == "" {
			name = strings.TrimSpace(c.Name)
		}
		if name == "" {
			continue
		}
		fmt.Fprintf(&b, "\n### %s\n", name)
		if note := strings.TrimSpace(c.Note); note != "" {
			fmt.Fprintf(&b, "Metadata: %s\n", note)
		}
		if personality := strings.TrimSpace(c.Personality); personality != "" {
			fmt.Fprintf(&b, "Personality: %s\n", personality)
		}
		if example := strings.TrimSpace(c.Example); example != "" {
			fmt.Fprintf(&b, "Example: %s\n", example)
		}
		if desc := strings.TrimSpace(c.Description.Content); desc != "" {
			fmt.Fprintf(&b, "Description:\n%s\n", desc)
		}
		if notes := strings.TrimSpace(c.Notes.Content); notes != "" {
			fmt.Fprintf(&b, "Notes:\n%s\n", notes)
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
					fmt.Fprintf(&b, "\nEntry %s: %s\n", entry, desc)
				}
			}
		}
	}
	return strings.TrimSpace(b.String())
}

func formatExamples(examples []universe.Scenario) string {
	if len(examples) > 3 {
		examples = examples[:3]
	}
	var b strings.Builder
	for _, sc := range examples {
		name := strings.TrimSpace(sc.Name)
		if name == "" {
			name = "(unnamed scenario)"
		}
		fmt.Fprintf(&b, "\n### %s\n", name)
		if note := strings.TrimSpace(sc.Note); note != "" {
			fmt.Fprintf(&b, "Note (authoring metadata): %s\n", note)
		}
		if text := strings.TrimSpace(sc.Instruction); text != "" {
			fmt.Fprintf(&b, "Instruction:\n%s\n", text)
		}
		if text := strings.TrimSpace(sc.PostInstruction); text != "" {
			fmt.Fprintf(&b, "Post instruction:\n%s\n", text)
		}
		if style := strings.TrimSpace(sc.ImageStyle); style != "" {
			fmt.Fprintf(&b, "Image style: %s\n", style)
		}
		if len(sc.FirstMessages) > 0 {
			b.WriteString("First messages:\n")
			for i, message := range sc.FirstMessages {
				fmt.Fprintf(&b, "%d. %s\n", i+1, strings.TrimSpace(message))
			}
		}
	}
	return strings.TrimSpace(b.String())
}

func formatScenario(sc *universe.Scenario) string {
	if sc == nil {
		return "(no scenario)"
	}
	var b strings.Builder
	name := strings.TrimSpace(sc.Name)
	if name == "" {
		name = "(unnamed scenario)"
	}
	fmt.Fprintf(&b, "Name: %s\n", name)
	if note := strings.TrimSpace(sc.Note); note != "" {
		fmt.Fprintf(&b, "Note (authoring metadata): %s\n", note)
	}
	if text := strings.TrimSpace(sc.Instruction); text != "" {
		fmt.Fprintf(&b, "\nInstruction:\n%s\n", text)
	}
	if text := strings.TrimSpace(sc.PostInstruction); text != "" {
		fmt.Fprintf(&b, "\nPost instruction:\n%s\n", text)
	}
	if style := strings.TrimSpace(sc.ImageStyle); style != "" {
		fmt.Fprintf(&b, "\nImage style: %s\n", style)
	}
	return strings.TrimSpace(b.String())
}

func formatGreetings(greetings []string) string {
	var b strings.Builder
	for i, greeting := range greetings {
		fmt.Fprintf(&b, "%d. %s\n", i+1, strings.TrimSpace(greeting))
	}
	return strings.TrimSpace(b.String())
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
		expanded, err := jsonc.Expand(raw)
		if err != nil {
			return Result{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
		}
		var card universe.Universe
		if err := json.Unmarshal(expanded, &card); err != nil {
			return Result{}, fmt.Errorf("%w: invalid universe JSON: %v", apperr.ErrValidation, err)
		}
		card.Name = identity.DisplayName(strings.TrimSpace(card.Name))
		if card.Name == "" {
			return Result{}, fmt.Errorf("%w: card name is empty", apperr.ErrValidation)
		}
		// The universe scope is the shell only: later steps own the cast,
		// lore, scenarios, regex, and gallery. Drop them before validation so a
		// stray later-step field cannot reject an otherwise valid shell.
		card.Images = nil
		card.Characters = nil
		card.Scenarios = nil
		card.Lorebook = nil
		card.Regex = universe.Universe{}.Regex
		if err := card.Validate(); err != nil {
			return Result{}, err
		}
		return Result{Kind: kind, Name: card.Name, Universe: &card}, nil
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
		return ParseScenario(text, nil, true)
	case KindGreeting:
		return ParseGreetings(text)
	default:
		return Result{}, fmt.Errorf("%w: unknown kind %q", apperr.ErrValidation, kind)
	}
}

// ParseScenario validates one scenario draft. `takenNames` (from the current
// card) is used only for collision checks and never enters the prompt.
// `requireGreetings` is false when the chain defers first_messages to the
// greeting scope.
func ParseScenario(text string, takenNames []string, requireGreetings bool) (Result, error) {
	raw, err := ExtractJSON(text)
	if err != nil {
		return Result{}, err
	}
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	// The scope is one scenario. Accept a single object or a one-item
	// {"scenarios":[...]} envelope from a model that still uses the old shape.
	var envelope struct {
		Scenarios []json.RawMessage `json:"scenarios"`
	}
	if err := json.Unmarshal(expanded, &envelope); err != nil {
		return Result{}, fmt.Errorf("%w: invalid scenario JSON: %v", apperr.ErrValidation, err)
	}
	if envelope.Scenarios != nil {
		switch len(envelope.Scenarios) {
		case 0:
			return Result{}, fmt.Errorf("%w: the model returned no scenarios", apperr.ErrValidation)
		case 1:
			expanded = envelope.Scenarios[0]
		default:
			return Result{}, fmt.Errorf("%w: the model returned %d scenarios; one is expected", apperr.ErrValidation, len(envelope.Scenarios))
		}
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
	sc.FirstMessages = cleanList(sc.FirstMessages, 0)
	if requireGreetings && len(sc.FirstMessages) == 0 {
		return Result{}, fmt.Errorf("%w: scenario needs at least one first message", apperr.ErrValidation)
	}
	return Result{Kind: KindScenario, Name: sc.Name, Scenario: &sc}, nil
}

// ParseGreetings validates one greeting set. The model may return
// {"first_messages":[...]}, {"greetings":[...]}, or a bare array.
func ParseGreetings(text string) (Result, error) {
	raw, err := ExtractJSON(text)
	if err != nil {
		// A bare JSON array is also accepted.
		if start := strings.IndexByte(strings.TrimSpace(text), '['); start == 0 {
			raw = []byte(strings.TrimSpace(text))
		} else {
			return Result{}, err
		}
	}
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return Result{}, fmt.Errorf("%w: %v", apperr.ErrValidation, err)
	}
	var list []string
	trimmed := strings.TrimSpace(string(expanded))
	if strings.HasPrefix(trimmed, "[") {
		if err := json.Unmarshal(expanded, &list); err != nil {
			return Result{}, fmt.Errorf("%w: invalid greeting JSON: %v", apperr.ErrValidation, err)
		}
	} else {
		var envelope struct {
			FirstMessages []string `json:"first_messages"`
			Greetings     []string `json:"greetings"`
		}
		if err := json.Unmarshal(expanded, &envelope); err != nil {
			return Result{}, fmt.Errorf("%w: invalid greeting JSON: %v", apperr.ErrValidation, err)
		}
		list = envelope.FirstMessages
		if list == nil {
			list = envelope.Greetings
		}
	}
	list = cleanList(list, 6)
	if len(list) == 0 {
		return Result{}, fmt.Errorf("%w: the model returned no greetings", apperr.ErrValidation)
	}
	return Result{Kind: KindGreeting, Greetings: list}, nil
}

// cleanList trims entries, drops empties, removes exact duplicates, and caps the
// result when max > 0.
func cleanList(values []string, max int) []string {
	out := make([]string, 0, len(values))
	seen := make(map[string]bool, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
		if max > 0 && len(out) == max {
			break
		}
	}
	return out
}

// ExtractJSON returns the first balanced JSON object (or array) in text,
// ignoring markdown fences, preambles, and trailing commentary. A preamble that
// contains braces is skipped until a balanced value actually parses.
func ExtractJSON(text string) ([]byte, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, fmt.Errorf("%w: the model returned no text", apperr.ErrValidation)
	}
	for offset := 0; offset < len(text); {
		open := strings.IndexAny(text[offset:], "{[")
		if open < 0 {
			break
		}
		offset += open
		close, ok := matchingDelimiter(text[offset:])
		if ok {
			raw := []byte(text[offset : offset+close+1])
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
	if !strings.ContainsAny(text, "{[") {
		return nil, fmt.Errorf("%w: the model returned no JSON value", apperr.ErrValidation)
	}
	return nil, fmt.Errorf("%w: the model returned invalid JSON", apperr.ErrValidation)
}

// matchingDelimiter returns the index of the closing brace/bracket for the value
// at s[0], tracking strings and escapes so prose cannot unbalance it.
func matchingDelimiter(s string) (int, bool) {
	if len(s) == 0 || (s[0] != '{' && s[0] != '[') {
		return 0, false
	}
	open := s[0]
	var close byte
	if open == '{' {
		close = '}'
	} else {
		close = ']'
	}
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
		// Skip it while locating the value; jsonc.Expand handles it later.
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
		case open:
			depth++
		case close:
			depth--
			if depth == 0 {
				return i, true
			}
		}
	}
	return 0, false
}

// VariableDoc describes one template variable for the editor's help panel.
type VariableDoc struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// ScopeDoc documents one guided scope.
type ScopeDoc struct {
	Kind      Kind          `json:"kind"`
	Variables []VariableDoc `json:"variables"`
	Flags     []VariableDoc `json:"flags"`
}

// MacroDoc describes a runtime macro that passes through templates.
type MacroDoc struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

// Catalog is the editor-facing guide reference (variables, flags, macros, and
// the split marker), owned here so it cannot drift from the renderer.
type Catalog struct {
	Marker string     `json:"marker"`
	Macros []MacroDoc `json:"macros"`
	Scopes []ScopeDoc `json:"scopes"`
}

// Documentation returns the template reference shown while editing guides.
func Documentation() Catalog {
	return Catalog{
		Marker: texttemplate.DefaultSplit,
		Macros: []MacroDoc{
			{Name: "{{user}}", Description: "The chat's user persona name (or the profile name)."},
			{Name: "{{self}}", Description: "The owning card or character name."},
			{Name: "{{party}}", Description: "Party member names in party-generation text."},
			{Name: "{{universe}}", Description: "The active universe display name."},
			{Name: "{{allparty}}", Description: "Every roster name, including the user row."},
			{Name: "{{allnotuser}}", Description: "Every roster name except the user row."},
			{Name: "{{firstnotuser}}", Description: "The first non-user roster name."},
			{Name: "{{image_model}}", Description: "The image target model id (image surfaces only)."},
		},
		Scopes: []ScopeDoc{
			{
				Kind: KindUniverse,
				Variables: []VariableDoc{
					{Name: "{{universe_schema}}", Description: "The JSON output schema (injected from the scope's schema field)."},
				},
				Flags: []VariableDoc{
					{Name: "UR", Description: "The user-message marker; required once. The brief is inserted there."},
				},
			},
			{
				Kind: KindScenario,
				Variables: []VariableDoc{
					{Name: "{{METADATA}}", Description: "Universe display name, note, and tags."},
					{Name: "{{INSTRUCTIONS}}", Description: "Universe base instruction sets and post instructions."},
					{Name: "{{LORE}}", Description: "Included lorebook entries (only when L is true)."},
					{Name: "{{CHARACTERS}}", Description: "Included cast cards (only when C is true)."},
					{Name: "{{EXAMPLES}}", Description: "Up to three existing scenarios from the same universe."},
					{Name: "{{scenario_schema}}", Description: "The scenario JSON output schema."},
				},
				Flags: []VariableDoc{
					{Name: "UR", Description: "The user-message marker; required once. The brief is inserted there."},
					{Name: "L", Description: "True when lore is included and non-empty."},
					{Name: "C", Description: "True when the cast is included and non-empty."},
					{Name: "EXAMPLE", Description: "True when existing scenarios are available as examples."},
					{Name: "GREETINGS", Description: "True when this call should also write first_messages."},
				},
			},
			{
				Kind: KindGreeting,
				Variables: []VariableDoc{
					{Name: "{{METADATA}}", Description: "Universe display name, note, and tags."},
					{Name: "{{INSTRUCTIONS}}", Description: "Universe base instruction sets and post instructions."},
					{Name: "{{SCENARIO}}", Description: "The scenario the greetings belong to."},
					{Name: "{{LORE}}", Description: "Included lorebook entries (only when L is true)."},
					{Name: "{{CHARACTERS}}", Description: "Included cast cards (only when C is true)."},
					{Name: "{{EXISTING_GREETINGS}}", Description: "Current first messages to avoid repeating."},
					{Name: "{{greeting_schema}}", Description: "The greeting JSON output schema."},
				},
				Flags: []VariableDoc{
					{Name: "UR", Description: "The user-message marker; required once. The brief is inserted there."},
					{Name: "L", Description: "True when lore is included and non-empty."},
					{Name: "C", Description: "True when the cast is included and non-empty."},
					{Name: "EXISTING", Description: "True when the scenario already has greetings."},
				},
			},
		},
	}
}
