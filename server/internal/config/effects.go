package config

import (
	"reflect"
	"sort"
	"strings"
)

// EffectRule classifies application config leaves for runtime application.
// An empty RestartReason means the leaf is read live from the resolver; a
// non-empty reason means a change requires a clean restart with that reason
// recorded on syscontrol.
type effectRule struct {
	prefix        string
	restartReason string
}

// SystemConfigEffects classifies changed application config leaves into live
// application vs restart-required reasons. Rules match a dotted leaf path by
// longest prefix; unmatched leaves require a restart with reason "config".
type SystemConfigEffects struct {
	rules []effectRule
}

// NewSystemConfigEffects builds an empty effect registry.
func NewSystemConfigEffects() *SystemConfigEffects {
	return &SystemConfigEffects{}
}

// Register adds a rule for a dotted path prefix. restartReason "" means live.
func (e *SystemConfigEffects) Register(prefix, restartReason string) {
	if e == nil || prefix == "" {
		return
	}
	e.rules = append(e.rules, effectRule{prefix: prefix, restartReason: restartReason})
}

// DefaultAppConfigEffects returns the application config effect table for the
// shipped app catalog. Every app key must match a rule.
func DefaultAppConfigEffects() *SystemConfigEffects {
	e := NewSystemConfigEffects()
	e.Register("server.listen", "listen")
	e.Register("http.max_body_bytes", "")
	e.Register("http.trusted_proxies", "http")
	// Auth policy values are captured when the auth manager opens and need a
	// restart.
	e.Register("auth.", "auth")
	e.Register("sharing.", "")
	// Read whenever someone opens the server's address.
	e.Register("ui.", "")
	// Read when an administrator adds an account.
	e.Register("media.", "")
	// Compression policy is resolved per scan/status read.
	e.Register("compression.server.", "")
	e.Register("compression.browser.", "")
	// Vector matching is read for each prompt.
	e.Register("vectors.", "")
	// Companion supervision config is read at boot.
	e.Register("companion.", "companion")
	// The manager follows the switch at once.
	e.Register("companion.enabled", "")
	return e
}

// EffectReport is the classification of a set of changed config leaves.
type EffectReport struct {
	Changed         []string
	RestartReasons  []string
	RestartRequired bool
	Live            bool
}

func ruleMatches(prefix, path string) bool {
	if prefix == path {
		return true
	}
	if strings.HasSuffix(prefix, ".") {
		return strings.HasPrefix(path, prefix)
	}
	return strings.HasPrefix(path, prefix+".")
}

func (e *SystemConfigEffects) classify(path string) string {
	if e == nil {
		return "config"
	}
	best := -1
	reason := "config"
	for _, rule := range e.rules {
		if !ruleMatches(rule.prefix, path) {
			continue
		}
		if len(rule.prefix) > best {
			best = len(rule.prefix)
			reason = rule.restartReason
		}
	}
	return reason
}

// Classify maps changed leaf paths to restart reasons and live application.
func (e *SystemConfigEffects) Classify(changedPaths []string) EffectReport {
	report := EffectReport{Changed: append([]string(nil), changedPaths...)}
	reasons := map[string]bool{}
	for _, path := range changedPaths {
		reason := e.classify(path)
		if reason == "" {
			report.Live = true
			continue
		}
		reasons[reason] = true
	}
	for reason := range reasons {
		report.RestartReasons = append(report.RestartReasons, reason)
	}
	sort.Strings(report.RestartReasons)
	report.RestartRequired = len(report.RestartReasons) > 0
	return report
}

// ChangedLeafPaths returns dotted leaf paths whose values differ between
// before and after. Subtrees that appear or disappear contribute all of their
// leaves; object traversal recurses; arrays and scalars compare whole values.
func ChangedLeafPaths(before, after map[string]any) []string {
	out := []string{}
	collectChangedLeaves("", before, after, &out)
	sort.Strings(out)
	return out
}

func collectChangedLeaves(prefix string, before, after map[string]any, out *[]string) {
	keys := map[string]bool{}
	for k := range before {
		keys[k] = true
	}
	for k := range after {
		keys[k] = true
	}
	sorted := make([]string, 0, len(keys))
	for k := range keys {
		sorted = append(sorted, k)
	}
	sort.Strings(sorted)
	for _, k := range sorted {
		path := k
		if prefix != "" {
			path = prefix + "." + k
		}
		bv, bOk := before[k]
		av, aOk := after[k]
		bMap, bIsMap := bv.(map[string]any)
		aMap, aIsMap := av.(map[string]any)
		if (bIsMap || !bOk) && (aIsMap || !aOk) && (bIsMap || aIsMap) {
			// Treat missing as empty object only when the other side is an
			// object so added/removed subtrees expand to leaf paths.
			if !bOk {
				bMap = nil
			}
			if !aOk {
				aMap = nil
			}
			collectChangedLeaves(path, bMap, aMap, out)
			continue
		}
		if !bOk && !aOk {
			continue
		}
		if bOk != aOk || !reflect.DeepEqual(bv, av) {
			*out = append(*out, path)
		}
	}
}
