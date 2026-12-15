// Package universe owns the universe manager: the scenario-based
// point of entry (spec: "think character cards in SillyTavern but
// universe scenario based as point of entry including instructions").
//
// The universe IS the main card and instructor. A chat hangs off a
// universe; the chat system pulls instructions from it.
//
// Shape (one folder per universe, folders are the source of truth —
// this manager only reads/ingests, never writes):
//
//	defaults/universe/<name>/<name>.json   (preferred)
//	defaults/universe/<name>/universe.json (legacy fallback)
//
// Chats reference universes by Name (globally unique). Scenarios are
// single-select adjustments expanding the card (one active per chat);
// instruction sets are multi-toggle. Metadata is deliberately flat at
// the top level — a nested "metadata" object bought nothing over Note.
package universe

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/imageasset"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/promptscope"
	"chronicles-decree/server/src/regex"
)

// Universe is one universe card.
type Universe struct {
	// Name is the unique id; chats reference universes by name.
	Name string `json:"name"`
	// Note is meta text (who this is for); never prompt text.
	Note string `json:"note,omitempty"`

	// Flat metadata (top level, deliberately ungrouped).
	CreatedBy string   `json:"created_by,omitempty"`
	Version   string   `json:"version,omitempty"` // free-form string, not semver-parsed
	Tags      []string `json:"tags,omitempty"`
	// UpdatedAt is the RFC3339Nano write token carried in the persisted card
	// envelope. Empty means the card predates the token; every card write
	// stamps a fresh value.
	UpdatedAt string `json:"updated_at,omitempty"`

	// Example / PartyExample are plain generation text. Example is the
	// normal universe example; PartyExample is used by party generation.
	Example      string `json:"example,omitempty"`
	PartyExample string `json:"party_example,omitempty"`

	// Instructions are the card's base instruction sets, each
	// toggleable on/off per chat (DefaultToggle = starting state).
	Instructions []InstructionSet `json:"instructions,omitempty"`
	// PostInstructions are the card's tail instruction sets — same
	// toggleable shape as Instructions, but bound for the volatile
	// block (close to attention) instead of the static block.
	PostInstructions []InstructionSet `json:"post_instructions,omitempty"`
	// Scenarios are single-select adjustments expanding the card
	// (one active per chat); each carries its own entry greetings.
	Scenarios []Scenario `json:"scenarios,omitempty"`
	// Lorebook holds universe-scoped references keyed by rule name.
	// Read-only template data; the engine normalizes defaults.
	Lorebook map[string]lorebooks.Spec `json:"lorebook,omitempty"`
	// Regex holds card-scoped transforms. They run before the profile's
	// user.config.regex rules; inbound history rules can strip setup/tracking
	// markup before the model sees it.
	Regex regex.RuleSet `json:"regex,omitempty"`
	// Characters are cards shipped in <folder>/characters/*.json. They
	// are predefined party members (static assets, like lorebook
	// entries): imported or reset into the profile library, never
	// referenced by the card. Populated by the loader, never written.
	Characters []CharacterCard `json:"characters,omitempty"`
	// Images is the tagged cover gallery stored in <folder>/images/.
	// The first asset is the default cover.
	Images []imageasset.Asset `json:"images,omitempty"`
}

// CharacterCard is one character sheet shipped with a universe folder.
// It uses the global character sheet shape (description/notes are
// content + trigger objects); Key is the file stem.
type CharacterCard struct {
	Key         string                    `json:"key"`
	Name        string                    `json:"name"`
	Note        string                    `json:"note,omitempty"`
	CreatedBy   string                    `json:"created_by,omitempty"`
	Version     string                    `json:"version,omitempty"`
	Tags        []string                  `json:"tags,omitempty"`
	Persona     bool                      `json:"persona,omitempty"`
	Personality string                    `json:"personality,omitempty"`
	Example     string                    `json:"example,omitempty"`
	Description character.Entry           `json:"description"`
	Notes       character.Entry           `json:"notes"`
	Entries     map[string]lorebooks.Spec `json:"entries,omitempty"`
	Config      map[string]any            `json:"config,omitempty"`
}

// Character returns the card with the given key.
func (u *Universe) Character(key string) (CharacterCard, bool) {
	for _, c := range u.Characters {
		if c.Key == key {
			return c, true
		}
	}
	return CharacterCard{}, false
}

// LorebookEntries normalizes the universe lorebook map into engine
// entries. IDs are assigned in priority/name order so the [G2,R#] tags
// stay stable for a given card.
func (u *Universe) LorebookEntries() ([]lorebooks.Entry, error) {
	out := make([]lorebooks.Entry, 0, len(u.Lorebook))
	for name, spec := range u.Lorebook {
		entry, err := spec.Normalize(name)
		if err != nil {
			return nil, fmt.Errorf("%w: universe %q: lorebook: %v", apperr.ErrValidation, u.Name, err)
		}
		entry.Home = lorebooks.HomeUniverse
		out = append(out, entry)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Priority != out[j].Priority {
			return out[i].Priority < out[j].Priority
		}
		return out[i].Name < out[j].Name
	})
	for i := range out {
		out[i].ID = int64(i + 1)
	}
	return out, nil
}

// InstructionSet is one toggleable base instruction set.
type InstructionSet struct {
	Name string `json:"name"` // unique within Instructions
	// Note is meta text for UI/picker; never prompt text.
	Note string `json:"note,omitempty"`
	// Instructions is the prompt text.
	Instructions string `json:"instructions"`
	// DefaultToggle is the per-chat starting state of this set.
	DefaultToggle bool `json:"default_toggle,omitempty"`
	// Required keeps the set always on: per-chat toggles cannot disable
	// it. It lives in the card, so a template cannot be "required" by
	// reference.
	Required bool `json:"required,omitempty"`
	// Scope selects the generation surfaces this set applies to. Empty
	// means every surface.
	Scope promptscope.Set `json:"scope,omitempty"`
}

// Enabled resolves the effective per-chat state. Required wins; otherwise
// a stored override wins over DefaultToggle.
func (s InstructionSet) Enabled(overrides map[string]bool) bool {
	if s.Required {
		return true
	}
	if v, ok := overrides[s.Name]; ok {
		return v
	}
	return s.DefaultToggle
}

// ClampToggles removes stored overrides for required instruction sets:
// the card owns their state, so a chat can never disable them.
func (u Universe) ClampToggles(toggles map[string]bool) map[string]bool {
	if len(toggles) == 0 {
		return toggles
	}
	required := map[string]bool{}
	for _, s := range u.Instructions {
		if s.Required {
			required[s.Name] = true
		}
	}
	for _, s := range u.PostInstructions {
		if s.Required {
			required[s.Name] = true
		}
	}
	if len(required) == 0 {
		return toggles
	}
	out := make(map[string]bool, len(toggles))
	for name, value := range toggles {
		if !required[name] {
			out[name] = value
		}
	}
	return out
}

// Scenario is a single-select adjustment with entry greetings.
type Scenario struct {
	Name string `json:"name"` // unique within Scenarios
	// Note is meta text (what this adjustment does); never prompt text.
	Note string `json:"note,omitempty"`
	// Instruction is the adjustment text; may be empty when the
	// scenario is only a greeting set.
	Instruction string `json:"instruction,omitempty"`
	// PostInstruction is the scenario-scoped tail instruction; rides
	// with the scenario into the volatile block. Single string, not
	// an array — it's scenario state, not a card-wide toggle set.
	PostInstruction string `json:"post_instruction,omitempty"`
	// ImageStyle biases image prompt generation / native generation for
	// this scenario. Scenario-scoped: switching scenarios switches the
	// style (empty = no bias).
	ImageStyle string `json:"image_style,omitempty"`
	// Scope selects the generation surfaces this scenario's instruction
	// and post instruction apply to. Empty means every surface.
	Scope promptscope.Set `json:"scope,omitempty"`
	// FirstMessages are the entry greetings (chat picks one at start).
	FirstMessages []string `json:"first_messages,omitempty"`
}

// Validate checks shape: non-empty unique names, non-empty base
// instruction text, no duplicate instruction/scenario names.
func (u *Universe) Validate() error {
	if strings.TrimSpace(u.Name) == "" {
		return vf("universe: name is required")
	}
	seen := make(map[string]bool, len(u.Instructions)+len(u.PostInstructions)+len(u.Scenarios))
	for i := range u.Instructions {
		ins := &u.Instructions[i]
		if strings.TrimSpace(ins.Name) == "" {
			return vf("universe %q: instructions[%d]: name is required", u.Name, i)
		}
		if seen[ins.Name] {
			return vf("universe %q: duplicate instruction set %q", u.Name, ins.Name)
		}
		seen[ins.Name] = true
		if strings.TrimSpace(ins.Instructions) == "" {
			return vf("universe %q: instruction set %q has empty instructions", u.Name, ins.Name)
		}
		scope, err := promptscope.Normalize(ins.Scope)
		if err != nil {
			return vf("universe %q: instruction set %q: %v", u.Name, ins.Name, err)
		}
		ins.Scope = scope
	}
	for i := range u.PostInstructions {
		ins := &u.PostInstructions[i]
		if strings.TrimSpace(ins.Name) == "" {
			return vf("universe %q: post_instructions[%d]: name is required", u.Name, i)
		}
		if seen[ins.Name] {
			return vf("universe %q: duplicate post instruction set %q", u.Name, ins.Name)
		}
		seen[ins.Name] = true
		if strings.TrimSpace(ins.Instructions) == "" {
			return vf("universe %q: post instruction set %q has empty instructions", u.Name, ins.Name)
		}
		scope, err := promptscope.Normalize(ins.Scope)
		if err != nil {
			return vf("universe %q: post instruction set %q: %v", u.Name, ins.Name, err)
		}
		ins.Scope = scope
	}
	for i := range u.Scenarios {
		sc := &u.Scenarios[i]
		if strings.TrimSpace(sc.Name) == "" {
			return vf("universe %q: scenarios[%d]: name is required", u.Name, i)
		}
		if seen[sc.Name] {
			return vf("universe %q: scenario %q collides with an instruction set name", u.Name, sc.Name)
		}
		seen[sc.Name] = true
		scope, err := promptscope.Normalize(sc.Scope)
		if err != nil {
			return vf("universe %q: scenario %q: %v", u.Name, sc.Name, err)
		}
		sc.Scope = scope
	}
	if _, err := u.LorebookEntries(); err != nil {
		return err
	}
	if _, errs := regex.CompileSet(u.Regex, "User", "Self"); len(errs) > 0 {
		return vf("universe %q: %v", u.Name, errs[0])
	}
	images, err := imageasset.Normalize(u.Images)
	if err != nil {
		return vf("universe %q: %v", u.Name, err)
	}
	u.Images = images
	return nil
}

// ScenarioLabel turns a stored scenario id into a human display label
// (`late_shift_slow_burn` -> "Late Shift Slow Burn"). Stored names stay
// unchanged; this is display and default-chat-name only.
func ScenarioLabel(name string) string {
	cleaned := strings.NewReplacer("_", " ", "-", " ").Replace(strings.TrimSpace(name))
	fields := strings.Fields(cleaned)
	small := map[string]bool{
		"a": true, "an": true, "and": true, "as": true, "at": true,
		"but": true, "by": true, "for": true, "in": true, "of": true,
		"on": true, "or": true, "the": true, "to": true, "via": true, "vs": true,
	}
	for i, field := range fields {
		if i > 0 && small[strings.ToLower(field)] {
			fields[i] = strings.ToLower(field)
			continue
		}
		runes := []rune(field)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		fields[i] = string(runes)
	}
	return strings.Join(fields, " ")
}

// Scenario returns the named scenario (single-select lookup).
func (u *Universe) Scenario(name string) (Scenario, bool) {
	for _, sc := range u.Scenarios {
		if sc.Name == name {
			return sc, true
		}
	}
	return Scenario{}, false
}

// InstructionSet returns the named base instruction set.
func (u *Universe) InstructionSet(name string) (InstructionSet, bool) {
	for _, ins := range u.Instructions {
		if ins.Name == name {
			return ins, true
		}
	}
	return InstructionSet{}, false
}

// PostInstructionSet returns the named post instruction set.
func (u *Universe) PostInstructionSet(name string) (InstructionSet, bool) {
	for _, ins := range u.PostInstructions {
		if ins.Name == name {
			return ins, true
		}
	}
	return InstructionSet{}, false
}

// ParseUniverse parses one universe.json payload (tests + import path).
// Templates may carry JSONC comments.
func ParseUniverse(raw []byte) (*Universe, error) {
	expanded, err := jsonc.Expand(raw)
	if err != nil {
		return nil, fmt.Errorf("universe: parse: %w", err)
	}
	var u Universe
	if err := json.Unmarshal(expanded, &u); err != nil {
		return nil, fmt.Errorf("universe: parse: %w", err)
	}
	if err := u.Validate(); err != nil {
		return nil, err
	}
	return &u, nil
}

// fileName is the legacy/explicit per-folder definition file. New cards are
// written as <folder>.json (cardFileName); universe.json stays supported for
// hand-authored and older folders.
const fileName = "universe.json"

// charactersDir is the per-folder character card directory.
const charactersDir = "characters"

// cardFileName is the preferred card file for a folder: the folder name plus
// .json. Shared cards then keep their unique names, and the folder (not the
// file) is free to be a friendly label.
func cardFileName(folder string) string {
	return folder + ".json"
}

// folderPath is the preferred card path: <root>/<folder>/<folder>.json.
func folderPath(root, folder string) string {
	return filepath.Join(root, folder, cardFileName(folder))
}

// cardPath resolves the card file inside <root>/<folder>: <folder>.json first,
// then the legacy universe.json. A missing card returns the preferred path so
// errors name the file a new card would use.
func cardPath(root, folder string) string {
	preferred := folderPath(root, folder)
	if fileExists(preferred) {
		return preferred
	}
	legacy := filepath.Join(root, folder, fileName)
	if fileExists(legacy) {
		return legacy
	}
	return preferred
}

// fileExists reports a regular file (not a directory or missing path).
func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}
