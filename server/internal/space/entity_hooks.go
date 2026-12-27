package space

import (
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/cardparts"
	"chronicles-decree/server/internal/character"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/lorebook"
	"chronicles-decree/server/internal/promptbook"
	"chronicles-decree/server/internal/promptscope"
	"chronicles-decree/server/internal/quickreply"
	"chronicles-decree/server/internal/regex"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

// Entity manager hooks wiring the semantic validators into the entity
// managers. All hooks share these helpers so stored shapes stay canonical.

// universeHooks builds the universe semantic validators. The extension manager
// supplies its cap-aware definition validation; with nil, as when the shipped
// templates are checked before any profile opens, package default caps apply.
func universeHooks(extMgr *extensions.Manager) universe.Hooks {
	var validateExtensions func([]json.RawMessage) error
	if extMgr != nil {
		validateExtensions = func(raws []json.RawMessage) error {
			_, err := extMgr.ValidateDefinitions(raws)
			return err
		}
	} else {
		validateExtensions = func(raws []json.RawMessage) error {
			_, err := extensions.ValidateDefinitions(raws)
			return err
		}
	}
	parts := func(character bool) cardparts.Hooks {
		return cardparts.Hooks{
			NormalizeScope:     normalizeScope,
			ValidateRegex:      func(raw json.RawMessage) error { return validateCardRegex(raw, character) },
			ValidateExtensions: validateExtensions,
		}
	}
	return universe.Hooks{Hooks: parts(false), Sheets: parts(true), NormalizeLoreSpec: normalizeLoreSpec}
}

// characterHooks are the validators a universe card uses for its characters.
func characterHooks(extMgr *extensions.Manager) character.Hooks {
	return character.Hooks{Hooks: universeHooks(extMgr).Sheets, NormalizeLoreSpec: normalizeLoreSpec}
}

func lorebookHooks() lorebook.Hooks {
	return lorebook.Hooks{NormalizeLoreSpec: normalizeLoreSpec}
}

func promptbookHooks() promptbook.Hooks {
	return promptbook.Hooks{
		NormalizeScope:    normalizeScope,
		ValidatePlacement: validatePromptbookPlacement,
	}
}

func quickreplyHooks(registry *commands.Registry) quickreply.Hooks {
	return quickreply.Hooks{ValidateShortcut: registry.ValidateShortcut}
}

func normalizeScope(raw []string) ([]string, error) {
	set, err := promptscope.NormalizeStrings(raw)
	if err != nil {
		return nil, err
	}
	out := make([]string, len(set))
	for i, surface := range set {
		out[i] = string(surface)
	}
	return out, nil
}

func validateCardRegex(raw json.RawMessage, character bool) error {
	var set regex.RuleSet
	if err := library.DecodeStrictJSON(raw, &set); err != nil {
		return apperr.Validation("invalid card regex", library.ErrorText(err))
	}
	errs := append(regex.ValidateRuleSet(set), regex.ValidateScopes(set, character)...)
	if len(errs) == 0 {
		return nil
	}
	details := make([]string, 0, len(errs))
	for _, err := range errs {
		details = append(details, err.Error())
	}
	return apperr.Validation("invalid card regex", strings.Join(details, "; "))
}

func normalizeLoreSpec(key string, raw json.RawMessage) (json.RawMessage, error) {
	return lore.NormalizeSpecJSON(key, raw)
}

func validatePromptbookPlacement(placement string) error {
	return scroll.ValidatePromptbookPlacement(placement)
}
