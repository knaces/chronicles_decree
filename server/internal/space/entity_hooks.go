package space

import (
	"bytes"
	"encoding/json"
	"strings"

	"chronicles-decree/server/internal/apperr"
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

// Entity manager hooks wiring the W3 semantic validators into W2 storage
// managers. All hooks share these helpers so stored shapes stay canonical.

// universeHooks builds the universe semantic validators. An optional extension
// manager supplies its cap-aware definition validation; without one, package
// default caps apply.
func universeHooks(extMgrs ...*extensions.Manager) universe.Hooks {
	var validateExtensions func([]json.RawMessage) error
	if len(extMgrs) > 0 && extMgrs[0] != nil {
		extMgr := extMgrs[0]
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
	return universe.Hooks{
		NormalizeScope:     normalizeScope,
		ValidateRegex:      validateCardRegex,
		NormalizeLoreSpec:  normalizeLoreSpec,
		ValidateExtensions: validateExtensions,
	}
}

func characterHooks() character.Hooks {
	return character.Hooks{
		NormalizeLoreSpec: normalizeLoreSpec,
		ValidateEntry:     validateCharacterEntry,
	}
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

func validateCardRegex(raw json.RawMessage) error {
	var set regex.RuleSet
	if err := library.DecodeStrictJSON(raw, &set); err != nil {
		return apperr.Validation("invalid card regex", library.ErrorText(err))
	}
	errs := regex.ValidateRuleSet(set)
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

func validateCharacterEntry(role string, entry character.Entry) error {
	var scope lore.ScopeSpec
	if trimmed := bytes.TrimSpace(entry.Scope); len(trimmed) > 0 && string(trimmed) != "null" {
		if err := library.DecodeStrictJSON(trimmed, &scope); err != nil {
			return apperr.Validation("invalid sheet entry", role+".scope: "+library.ErrorText(err))
		}
	}
	spec := lore.Spec{
		Enabled:      entry.Enabled,
		Description:  strings.TrimSpace(entry.Content),
		Transient:    entry.Transient != nil && *entry.Transient,
		Priority:     entry.Priority,
		IgnoreBudget: entry.IgnoreBudget,
		Scope:        scope,
		TurnType:     entry.TurnType,
		OnTurnCount:  entry.OnTurnCount,
		Probability:  entry.Probability,
		Match: &lore.MatchSpec{
			MatchTurns:       entry.MatchTurns,
			MatchTokenWindow: entry.MatchTokenWindow,
			Keyword:          &lore.Keyword{List: entry.Keywords},
		},
	}
	// Empty description/notes content is allowed; validate trigger fields only.
	if spec.Description == "" {
		spec.Description = "character entry"
	}
	_, err := lore.Normalize(role, spec)
	return err
}

func validatePromptbookPlacement(placement string) error {
	return scroll.ValidatePromptbookPlacement(placement)
}
