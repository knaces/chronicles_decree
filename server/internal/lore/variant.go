package lore

import (
	"strings"

	"chronicles-decree/server/internal/promptscope"
)

// Variant names one insertion-block flavor with its own defaults. Every
// variant shares the lore.Spec fields and Normalize evaluation; variants only
// fill omitted defaults.
type Variant string

const (
	// VariantCharacterDescription is a character sheet description block:
	// enabled, every turn (always-on), chat + active party surfaces.
	VariantCharacterDescription Variant = "character-description"
	// VariantCharacterNotes is a character sheet notes block: transient,
	// fuzzy {{self}} keyword, chat-only surface and scan scope.
	VariantCharacterNotes Variant = "character-notes"
)

func boolPtr(v bool) *bool { return &v }

// cloneSpec deep-copies the optional pointer/slice fields a variant may fill
// so callers' specs are never mutated through shared pointers.
func cloneSpec(s Spec) Spec {
	if s.Surfaces != nil {
		cp := make([]string, len(s.Surfaces))
		copy(cp, s.Surfaces)
		s.Surfaces = cp
	}
	if s.Match != nil {
		m := *s.Match
		if m.Keyword != nil {
			kw := *m.Keyword
			if m.Keyword.List != nil {
				kw.List = make([]string, len(m.Keyword.List))
				copy(kw.List, m.Keyword.List)
			}
			m.Keyword = &kw
		}
		if m.ScoreMatch != nil {
			sc := *m.ScoreMatch
			m.ScoreMatch = &sc
		}
		s.Match = &m
	}
	return s
}

// applyVariantDefaults fills omitted fields with the variant defaults while
// preserving explicit overrides (including explicit false and explicit empty
// surfaces/keyword lists).
func applyVariantDefaults(v Variant, s Spec) Spec {
	s = cloneSpec(s)
	switch v {
	case VariantCharacterDescription:
		if s.Enabled == nil {
			s.Enabled = boolPtr(true)
		}
		if s.Transient == nil {
			s.Transient = boolPtr(false)
		}
		if s.IgnoreBudget == nil {
			s.IgnoreBudget = boolPtr(false)
		}
		if s.Surfaces == nil {
			s.Surfaces = []string{string(promptscope.User), string(promptscope.Party)}
		}
		if strings.TrimSpace(s.TurnType) == "" {
			s.TurnType = TurnAny
		}
		if s.Scope.Chat == nil {
			s.Scope.Chat = boolPtr(true)
		}
		if s.Scope.ActiveParty == nil {
			s.Scope.ActiveParty = boolPtr(true)
		}
	case VariantCharacterNotes:
		if s.Enabled == nil {
			s.Enabled = boolPtr(true)
		}
		if s.Transient == nil {
			s.Transient = boolPtr(true)
		}
		if s.IgnoreBudget == nil {
			s.IgnoreBudget = boolPtr(false)
		}
		if s.Surfaces == nil {
			s.Surfaces = []string{string(promptscope.User)}
		}
		if strings.TrimSpace(s.TurnType) == "" {
			s.TurnType = TurnAny
		}
		if s.Scope.Chat == nil {
			s.Scope.Chat = boolPtr(true)
		}
		if s.Scope.ActiveParty == nil {
			s.Scope.ActiveParty = boolPtr(false)
		}
		if s.Scope.Instructions == nil {
			s.Scope.Instructions = boolPtr(false)
		}
		if s.Scope.Lorebooks == nil {
			s.Scope.Lorebooks = boolPtr(false)
		}
		var m MatchSpec
		if s.Match != nil {
			m = *s.Match
		}
		var kw Keyword
		if m.Keyword != nil {
			kw = *m.Keyword
		}
		if kw.List == nil {
			kw.List = []string{"{{self}}"}
		}
		if kw.Fuzzy == nil {
			kw.Fuzzy = boolPtr(true)
		}
		m.Keyword = &kw
		s.Match = &m
	}
	return s
}

// NormalizeVariant validates a spec under one variant's defaults, returning the
// canonical Spec (variant defaults and explicit overrides materialized) and
// the normalized Entry. Blank descriptions are accepted for character block
// variants because callers omit empty blocks; all field validation still runs.
func NormalizeVariant(v Variant, name string, spec Spec) (Spec, Entry, error) {
	s := applyVariantDefaults(v, spec)
	trimmed := strings.TrimSpace(s.Description)
	check := s
	if trimmed == "" {
		check.Description = name
		if strings.TrimSpace(check.Description) == "" {
			check.Description = "description"
		}
	}
	entry, err := Normalize(name, check)
	if err != nil {
		return Spec{}, Entry{}, err
	}
	s.Description = trimmed
	s.Compressed = strings.TrimSpace(s.Compressed)
	s.CompressedModel = strings.TrimSpace(s.CompressedModel)
	if s.TurnType != "" {
		s.TurnType = strings.TrimSpace(s.TurnType)
	}
	if s.Surfaces != nil {
		set, err := promptscope.NormalizeStrings(s.Surfaces)
		if err != nil {
			return Spec{}, Entry{}, err
		}
		s.Surfaces = make([]string, len(set))
		for i, surface := range set {
			s.Surfaces[i] = string(surface)
		}
	}
	entry.Description = trimmed
	return s, entry, nil
}
