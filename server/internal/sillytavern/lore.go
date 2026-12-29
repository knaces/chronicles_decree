package sillytavern

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/library"
	"chronicles-decree/server/internal/lore"
)

// regexKeyRe is SillyTavern's /pattern/flags key syntax.
var regexKeyRe = regexp.MustCompile(`^/(\\.|[^\\/])+/[dgimsuvy]*$`)

// maxTimedMessages bounds an imported sticky or cooldown to a sane integer.
const maxTimedMessages = 1_000_000

type loreEntryRaw struct {
	raw    json.RawMessage
	mapKey string
	index  int
}

type mappedLoreEntry struct {
	Key       string
	Position  int
	Spec      json.RawMessage
	sortValue float64
	origIndex int
}

func collectLoreEntries(raw json.RawMessage) ([]loreEntryRaw, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil, false
	}
	switch trimmed[0] {
	case '[':
		var items []json.RawMessage
		if err := json.Unmarshal(trimmed, &items); err != nil {
			return nil, true
		}
		out := make([]loreEntryRaw, len(items))
		for i, item := range items {
			out[i] = loreEntryRaw{raw: item, index: i}
		}
		return out, false
	case '{':
		ordered, err := decodeObjectOrdered(trimmed)
		if err != nil {
			return nil, true
		}
		out := make([]loreEntryRaw, len(ordered))
		for i, kv := range ordered {
			out[i] = loreEntryRaw{raw: kv.raw, mapKey: kv.key, index: i}
		}
		return out, false
	default:
		return nil, true
	}
}

type objectReader struct {
	top jsonObject
	ext jsonObject
}

func newObjectReader(m jsonObject) objectReader {
	reader := objectReader{top: m}
	if raw, ok := m["extensions"]; ok && !isNullRaw(raw) {
		trimmed := bytes.TrimSpace(raw)
		if len(trimmed) > 0 && trimmed[0] == '{' {
			if obj, err := decodeJSONObject(raw, "entry extensions"); err == nil {
				reader.ext = obj
			}
		}
	}
	return reader
}

func (r objectReader) has(keys ...string) (json.RawMessage, bool) {
	for _, key := range keys {
		if raw, ok := r.top[key]; ok && !isNullRaw(raw) {
			return raw, true
		}
	}
	for _, key := range keys {
		if raw, ok := r.ext[key]; ok && !isNullRaw(raw) {
			return raw, true
		}
	}
	return nil, false
}

func (r objectReader) string(keys ...string) (string, bool, bool) {
	raw, ok := r.has(keys...)
	if !ok {
		return "", false, false
	}
	value, valid := parseStringRaw(raw)
	if !valid {
		return "", true, false
	}
	return strings.TrimSpace(value), true, true
}

func (r objectReader) boolean(keys ...string) (bool, bool, bool) {
	raw, ok := r.has(keys...)
	if !ok {
		return false, false, false
	}
	value, valid := parseBoolRaw(raw)
	if !valid {
		return false, true, false
	}
	return value, true, true
}

func (r objectReader) number(keys ...string) (float64, bool, bool) {
	raw, ok := r.has(keys...)
	if !ok {
		return 0, false, false
	}
	value, valid := parseNumberRaw(raw)
	if !valid {
		return 0, true, false
	}
	return value, true, true
}

func (r objectReader) boolTrue(keys ...string) bool {
	value, present, valid := r.boolean(keys...)
	return present && valid && value
}

func (r objectReader) positive(keys ...string) bool {
	value, present, valid := r.number(keys...)
	return present && valid && value > 0
}

func mapLoreEntries(raws []loreEntryRaw, names loreMacros, warn *warningLog) ([]mappedLoreEntry, error) {
	used := map[string]bool{}
	mapped := make([]mappedLoreEntry, 0, len(raws))
	for _, raw := range raws {
		entry, ok, err := mapLoreEntry(raw, used, names, warn)
		if err != nil {
			return nil, err
		}
		if ok {
			mapped = append(mapped, entry)
		}
	}
	if len(mapped) == 0 {
		return []mappedLoreEntry{}, nil
	}
	sort.SliceStable(mapped, func(i, j int) bool {
		if mapped[i].sortValue != mapped[j].sortValue {
			return mapped[i].sortValue < mapped[j].sortValue
		}
		return mapped[i].origIndex < mapped[j].origIndex
	})
	for i := range mapped {
		mapped[i].Position = i
	}
	return mapped, nil
}

func mapLoreEntry(raw loreEntryRaw, used map[string]bool, names loreMacros, warn *warningLog) (mappedLoreEntry, bool, error) {
	trimmed := bytes.TrimSpace(raw.raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		warn.add(fmt.Sprintf("lore entry %d is not an object; skipped", raw.index))
		return mappedLoreEntry{}, false, nil
	}
	entry, err := decodeJSONObject(raw.raw, fmt.Sprintf("lore entry %d", raw.index))
	if err != nil {
		warn.add(fmt.Sprintf("lore entry %d is not an object; skipped", raw.index))
		return mappedLoreEntry{}, false, nil
	}
	label := ""
	for _, field := range []string{"comment", "name"} {
		value, present, valid := stringField(entry, field)
		if present && valid {
			if value = strings.TrimSpace(value); value != "" {
				label = value
				break
			}
		}
	}
	if label == "" {
		if value, ok := scalarStringField(entry, "id"); ok {
			label = strings.TrimSpace(value)
		}
	}
	if label == "" && raw.mapKey != "" {
		label = strings.TrimSpace(raw.mapKey)
	}
	if label == "" {
		label = fmt.Sprintf("entry_%d", raw.index)
	}

	contentRaw, present, valid := stringField(entry, "content")
	content := names.text(contentRaw, warn)
	if !present || !valid || content == "" {
		warn.add(fmt.Sprintf("lore entry %q has blank content; skipped", label))
		return mappedLoreEntry{}, false, nil
	}

	reader := newObjectReader(entry)
	constant := false
	if value, present, valid := reader.boolean("constant"); present && valid {
		constant = value
	}
	var keys []string
	regexSkipped := false
	if rawKeys, ok := reader.has("keys", "key"); ok {
		values, nonStrings, malformed := decodeStringSlice(rawKeys)
		if malformed {
			warn.add("lore entries: key list is not a string or array; ignored")
		}
		if nonStrings > 0 {
			warn.add("lore entries: non-string keyword ignored")
		}
		for _, value := range values {
			// Keywords match literally here, so a regex key would never fire.
			if regexKeyRe.MatchString(strings.TrimSpace(value)) {
				regexSkipped = true
				if !constant {
					warn.add(fmt.Sprintf("lore entry %q: regex key %q is not supported; skipped", label, strings.TrimSpace(value)))
				}
				continue
			}
			value = names.keyword(value, warn)
			if value != "" {
				keys = append(keys, value)
			}
		}
	}
	// SillyTavern reads the second list only on a selective entry, and never on
	// a constant one, so nothing is lost otherwise.
	selective, given, valid := reader.boolean("selective")
	if rawSecondary, ok := reader.has("secondary_keys", "keysecondary"); ok && !constant && (selective || !given || !valid) {
		values, nonStrings, malformed := decodeStringSlice(rawSecondary)
		filtered := malformed || nonStrings > 0
		for _, value := range values {
			filtered = filtered || strings.TrimSpace(value) != ""
		}
		if filtered {
			warn.add(fmt.Sprintf("lore entry %q: its second keyword list is not supported; it joins on its main keywords alone", label))
		}
	}
	if constant {
		if len(keys) > 0 {
			warn.add("constant lore entry keys ignored")
			keys = nil
		}
	} else if len(keys) == 0 && !regexSkipped {
		warn.add(fmt.Sprintf("lore entry %q has no keys; skipped", label))
		return mappedLoreEntry{}, false, nil
	}

	enabled := true
	if value, present, valid := reader.boolean("enabled"); present && valid {
		enabled = value
	} else if value, present, valid := reader.boolean("disable"); present && valid {
		enabled = !value
	}
	// Without a keyword the entry would be always-on, so it imports disabled.
	if regexSkipped && !constant && len(keys) == 0 {
		warn.add(fmt.Sprintf("lore entry %q has no usable keys; imported disabled", label))
		enabled = false
	}
	ignoreBudget := false
	if value, present, valid := reader.boolean("ignoreBudget", "ignore_budget"); present && valid {
		ignoreBudget = value
	}

	probabilitySet := false
	probability := 0.0
	useProbabilityDisabled := false
	if use, present, valid := reader.boolean("useProbability"); present && valid && !use {
		useProbabilityDisabled = true
	}
	if probabilityRaw, present, valid := reader.number("probability"); present && !useProbabilityDisabled {
		if !valid {
			warn.add("lore entries: probability is not numeric; ignored")
		} else {
			if probabilityRaw < 0 {
				probabilityRaw = 0
				warn.add("lore entry probability clamped to 0..100")
			} else if probabilityRaw > 100 {
				probabilityRaw = 100
				warn.add("lore entry probability clamped to 0..100")
			}
			probability, probabilitySet = probabilityRaw, true
		}
	}
	// SillyTavern rolls probability only after the entry already triggered, so
	// it maps to a probability gate; 100 gates nothing.
	neverFires := probabilitySet && probability == 0
	if neverFires {
		warn.add("lore entries: probability 0 never triggers; entry imported disabled")
	}
	if neverFires || probability == 100 {
		probabilitySet = false
	}

	if _, ok := reader.has("position"); ok {
		warn.add(`ignored lore entry field "position"`)
	}
	if reader.boolTrue("case_sensitive", "caseSensitive") {
		warn.add(`ignored lore entry field "case_sensitive"`)
	}
	if reader.boolTrue("matchWholeWords", "match_whole_words") {
		warn.add(`ignored lore entry field "matchWholeWords"`)
	}
	if reader.boolTrue("use_regex", "useRegex") {
		warn.add(`ignored lore entry field "use_regex"`)
	}
	if reader.boolTrue("exclude_recursion", "excludeRecursion") {
		warn.add(`ignored lore entry field "exclude_recursion"`)
	}
	if reader.boolTrue("prevent_recursion", "preventRecursion") {
		warn.add(`ignored lore entry field "prevent_recursion"`)
	}
	if reader.boolTrue("delay_until_recursion", "delayUntilRecursion") {
		warn.add(`ignored lore entry field "delay_until_recursion"`)
	}
	// SillyTavern counts sticky and cooldown in messages, two to a turn.
	turns := func(field string) int {
		value, present, valid := reader.number(field)
		if !present || !valid || value <= 0 {
			return 0
		}
		return int(math.Ceil(math.Min(value, maxTimedMessages) / 2))
	}
	sticky, cooldown := turns("sticky"), turns("cooldown")
	if (sticky > 0 || cooldown > 0) && !probabilitySet {
		warn.add(fmt.Sprintf("lore entry %q: sticky and cooldown are kept but not used, because ordinary lore stays in the prompt once sent; turn on \"Keep at the end of the prompt\" to use them", label))
	}
	if reader.positive("delay") {
		warn.add(`ignored lore entry field "delay"`)
	}
	if value, present, valid := reader.string("group"); present && valid && value != "" {
		warn.add(`ignored lore entry field "group"`)
	}
	if reader.boolTrue("group_override", "groupOverride") {
		warn.add(`ignored lore entry field "group_override"`)
	}
	if value, present, valid := reader.number("group_weight", "groupWeight"); present && valid && value != 100 {
		warn.add(`ignored lore entry field "group_weight"`)
	}
	if reader.boolTrue("use_group_scoring", "useGroupScoring") {
		warn.add(`ignored lore entry field "use_group_scoring"`)
	}
	if reader.boolTrue("vectorized") {
		warn.add(`ignored lore entry field "vectorized"`)
	}

	sortValue := float64(raw.index)
	if value, present, valid := reader.number("insertion_order"); present && valid {
		sortValue = value
	} else if value, present, valid := reader.number("order"); present && valid {
		sortValue = value
	} else if value, present, valid := reader.number("priority"); present && valid {
		sortValue = value
	}

	key := label
	if used[key] {
		for n := 2; ; n++ {
			candidate := fmt.Sprintf("%s (%d)", label, n)
			if !used[candidate] {
				warn.add(fmt.Sprintf("duplicate lore entry key %q renamed to %q", label, candidate))
				key = candidate
				break
			}
		}
	}
	used[key] = true

	spec := lore.Spec{Description: content}
	if !enabled || neverFires {
		disabled := false
		spec.Enabled = &disabled
	}
	if ignoreBudget {
		flag := true
		spec.IgnoreBudget = &flag
	}
	if probabilitySet {
		value := probability
		gate := true
		spec.Probability, spec.ProbabilityGate = &value, &gate
	}
	if sticky > 0 {
		spec.Sticky = &sticky
	}
	if cooldown > 0 {
		spec.Cooldown = &cooldown
	}
	if constant {
		everyTurn := 1
		spec.OnTurnCount = &everyTurn
	} else if len(keys) > 0 {
		spec.Match = &lore.MatchSpec{Keyword: &lore.Keyword{List: keys}}
	}
	specRaw, err := json.Marshal(spec)
	if err != nil {
		return mappedLoreEntry{}, false, apperr.Internal(err)
	}
	normalized, err := lore.NormalizeSpecJSON(key, specRaw)
	if err != nil {
		return mappedLoreEntry{}, false, apperr.Validation("invalid mapped lore entry spec", library.ErrorText(err))
	}
	return mappedLoreEntry{
		Key: key, Spec: normalized, sortValue: sortValue, origIndex: raw.index,
	}, true, nil
}
