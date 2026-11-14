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
//	templates/universe/<name>/universe.json
//
// Chats reference universes by Name (globally unique). Scenarios are
// single-select adjustments expanding the card (one active per chat);
// instruction sets are multi-toggle. Metadata is deliberately flat at
// the top level — a nested "metadata" object bought nothing over Note.
package universe

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"sort"
	"strings"

	"chronicles-decree/server/src/apperr"
	"chronicles-decree/server/src/jsonc"
	"chronicles-decree/server/src/lorebooks"
	"chronicles-decree/server/src/regex"
)

func vf(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{apperr.ErrValidation}, args...)...)
}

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
	// Party response appends. Universe cards only carry the group
	// (consolidated) appends; individual replies use the character card.
	PartyGroupResponsePre  string `json:"party_group_response_pre,omitempty"`
	PartyGroupResponsePost string `json:"party_group_response_post,omitempty"`
	// ImageStyle biases image prompt generation / native generation.
	ImageStyle string `json:"image_style,omitempty"`
	// Promptbook lists promptbook entry names this universe references
	// (shareable supplements, referenced not copied). Unresolved names
	// are tolerated: the library may be empty at load time.
	Promptbook []string `json:"promptbook,omitempty"`
	// Lorebook holds universe-scoped references keyed by rule name.
	// Read-only template data; the engine normalizes defaults.
	Lorebook map[string]lorebooks.Spec `json:"lorebook,omitempty"`
	// Characters are cards shipped in <folder>/characters/*.json. They
	// are read-only templates, imported into the global library on
	// activation (never auto-seeded). Populated by the loader.
	Characters []CharacterCard `json:"characters,omitempty"`
	// Regex rules are universe-scoped pre/post transforms; merged
	// before user.config.regex rules.
	Regex []regex.Rule `json:"regex,omitempty"`
}

// CharacterCard is one character sheet shipped with a universe folder.
// Shape mirrors the global character sheet; Key is the file stem.
type CharacterCard struct {
	Key                     string         `json:"key"`
	Name                    string         `json:"name"`
	Note                    string         `json:"note,omitempty"`
	Description             string         `json:"description,omitempty"`
	PartySingleResponsePre  string         `json:"party_single_response_pre,omitempty"`
	PartySingleResponsePost string         `json:"party_single_response_post,omitempty"`
	ImageStyle              string         `json:"image_style,omitempty"`
	Tags                    []string       `json:"tags,omitempty"`
	Config                  map[string]any `json:"config,omitempty"`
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
			return nil, fmt.Errorf("universe %q: lorebook: %w", u.Name, err)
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
	for i, ins := range u.Instructions {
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
	}
	for i, ins := range u.PostInstructions {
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
	}
	for i, sc := range u.Scenarios {
		if strings.TrimSpace(sc.Name) == "" {
			return vf("universe %q: scenarios[%d]: name is required", u.Name, i)
		}
		if seen[sc.Name] {
			return vf("universe %q: scenario %q collides with an instruction set name", u.Name, sc.Name)
		}
		seen[sc.Name] = true
	}
	refs := make(map[string]bool, len(u.Promptbook))
	for i, ref := range u.Promptbook {
		name := strings.TrimSpace(ref)
		if name == "" {
			return vf("universe %q: promptbook[%d]: name is required", u.Name, i)
		}
		if refs[name] {
			return vf("universe %q: duplicate promptbook reference %q", u.Name, name)
		}
		refs[name] = true
	}
	if _, err := u.LorebookEntries(); err != nil {
		return err
	}
	for i, r := range u.Regex {
		if strings.TrimSpace(r.Name) == "" {
			return vf("universe %q: regex[%d]: name is required", u.Name, i)
		}
		enabled := true
		probe := r
		probe.Enabled = &enabled
		if _, errs := regex.Compile([]regex.Rule{probe}); len(errs) > 0 {
			return vf("universe %q: regex[%d] %q: %v", u.Name, i, r.Name, errs[0])
		}
	}
	return nil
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
	var u Universe
	if err := json.Unmarshal(jsonc.Strip(raw), &u); err != nil {
		return nil, fmt.Errorf("universe: parse: %w", err)
	}
	if err := u.Validate(); err != nil {
		return nil, err
	}
	return &u, nil
}

// fileName is the per-folder definition file.
const fileName = "universe.json"

// charactersDir is the per-folder character card directory.
const charactersDir = "characters"

// folderPath returns <root>/<folder>/universe.json.
func folderPath(root, folder string) string {
	return filepath.Join(root, folder, fileName)
}
