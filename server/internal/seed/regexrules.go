package seed

import (
	"encoding/json"
	"slices"
	"strings"

	"chronicles-decree/server/internal/config"
	"chronicles-decree/server/internal/defaults"
	"chronicles-decree/server/internal/regex"
	vals "chronicles-decree/server/internal/values"
)

// The regex lists hold shipped rules beside the user's own. So a shipped rule
// is a leaf by itself, found by its id, and the list as a whole is none:
// comparing or replacing it would count, or remove, the user's rules.
var ruleLists = []string{
	"prompting.regex." + regex.SectionRequest,
	"prompting.regex." + regex.SectionResponse,
	"prompting.regex." + regex.SectionDisplay,
}

// splitRules replaces each regex list among the leaves by its rules.
func splitRules(leaves []leaf) []leaf {
	out := make([]leaf, 0, len(leaves))
	for _, lf := range leaves {
		if !slices.Contains(ruleLists, lf.path) {
			out = append(out, lf)
			continue
		}
		rules, _ := lf.value.([]any)
		for _, rule := range rules {
			if id := ruleID(rule); id != "" {
				out = append(out, leaf{path: lf.path + "." + id, value: rule, list: lf.path})
			}
		}
	}
	return out
}

func ruleID(rule any) string {
	fields, _ := rule.(map[string]any)
	id, _ := fields["id"].(string)
	return id
}

// in returns what the profile has in the place of the leaf.
func (lf leaf) in(values map[string]any) (any, bool) {
	if lf.list == "" {
		return config.GetPath(values, lf.path)
	}
	rules, at := lf.find(values)
	if at < 0 {
		return nil, false
	}
	return rules[at], true
}

func (lf leaf) find(values map[string]any) ([]any, int) {
	raw, _ := config.GetPath(values, lf.list)
	rules, _ := raw.([]any)
	return rules, slices.IndexFunc(rules, func(rule any) bool { return ruleID(rule) == ruleID(lf.value) })
}

// put writes the shipped value: a rule at its place in the list, or at the end
// when it is not there.
func (lf leaf) put(values map[string]any) (map[string]any, error) {
	value := vals.CloneJSONValue(lf.value)
	if lf.list == "" {
		return config.SetPath(values, lf.path, value)
	}
	rules, at := lf.find(values)
	rules = slices.Clone(rules)
	if at < 0 {
		rules = append(rules, value)
	} else {
		rules[at] = value
	}
	return config.SetPath(values, lf.list, rules)
}

// hash compares rules by what they do: an editor may write out a field that the
// shipped file leaves at its default.
func (lf leaf) hash(value any) string {
	if lf.list != "" {
		var rule regex.Rule
		if raw, err := json.Marshal(value); err == nil && json.Unmarshal(raw, &rule) == nil {
			on := rule.IsEnabled()
			rule.Enabled = &on
			return defaults.LeafHash(rule)
		}
	}
	return defaults.LeafHash(value)
}

// restoreUnit puts a whole shipped section back. The rules of the regex lists
// that are the user's own stay.
func restoreUnit(values map[string]any, unit defaults.Unit) (map[string]any, error) {
	updated, err := config.SetPath(values, unit.ID, vals.CloneJSONMapNonNil(unit.Values))
	if err != nil {
		return nil, err
	}
	for _, path := range ruleLists {
		if !strings.HasPrefix(path, unit.ID+".") {
			continue
		}
		if own, ok := config.GetPath(values, path); ok {
			if updated, err = config.SetPath(updated, path, own); err != nil {
				return nil, err
			}
		}
	}
	for _, lf := range unitLeaves(unit) {
		if lf.list != "" {
			if updated, err = lf.put(updated); err != nil {
				return nil, err
			}
		}
	}
	return updated, nil
}
