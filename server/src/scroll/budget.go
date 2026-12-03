// Budget model: hard requirements first, then a context-scaled split of the
// remainder. This file is pure arithmetic (no storage / no engine state) so
// the planner can be unit-tested at any MCW without a chat.
package scroll

import (
	"fmt"
	"math"
	"strings"

	"chronicles-decree/server/src/compressor"
	"chronicles-decree/server/src/defaults"
)

// BudgetHard is the measured hard-block usage; the contract is
// docs/subsystems/prompting-scroll.md.
type BudgetHard struct {
	Instruct      int `json:"instruct"`
	CurrentTurn   int `json:"current_turn"`
	Recent        int `json:"recent"`
	Lore          int `json:"lore"`
	LoreBaked     int `json:"lore_baked,omitempty"`
	LoreTransient int `json:"lore_transient,omitempty"`
}

// BudgetTargets are the AT bucket caps. Summary is the residual.
type BudgetTargets struct {
	Reserved    int `json:"reserved"`
	Verbatim    int `json:"verbatim"`
	Compression int `json:"compression"`
	Summary     int `json:"summary"`
}

// BudgetUsed is the actual fill after allocation.
type BudgetUsed struct {
	Verbatim      int `json:"verbatim"`
	Compression   int `json:"compression"`
	Summary       int `json:"summary"`
	Appends       int `json:"appends"`
	TransientLore int `json:"transient_lore"`
}

// BudgetReport is the payload-facing budget snapshot.
type BudgetReport struct {
	Mode        string     `json:"mode"`
	Preset      string     `json:"preset,omitempty"`
	Compression string     `json:"compression,omitempty"`
	MCW         int        `json:"mcw"`
	Scale       float64    `json:"scale"`
	Hard        BudgetHard `json:"hard"`
	LoreBudget  int        `json:"lore_budget,omitempty"`
	LoreOverage int        `json:"lore_overage,omitempty"`
	// LoreLive is baked + transient + living appends (the actual lore in the
	// composed payload). LoreOverage is the rebuild-time LB overage that
	// reduced AT; LoreLiveOverage includes appends and is reporting-only.
	LoreLive        int           `json:"lore_live,omitempty"`
	LoreLiveOverage int           `json:"lore_live_overage,omitempty"`
	AT              int           `json:"at"`
	Targets         BudgetTargets `json:"targets"`
	Used            BudgetUsed    `json:"used"`
	// SummaryOn reports whether the summary bucket is enabled (Traditional
	// and Advanced summary=0 disable it).
	SummaryOn bool `json:"summary_on,omitempty"`
	// HardError is set when INSTRUCT + CT alone exceed MCW: the protected
	// minimum cannot be built. Callers must fail the pull instead of warning.
	HardError string   `json:"hard_error,omitempty"`
	Warnings  []string `json:"warnings,omitempty"`
}

// DefaultBudgetScaleBounds mirrors the shipped ramp.
const (
	DefaultRampMin = 8192
	DefaultRampMax = 65536
)

// budgetScale maps MCW onto 0..1 between the configured ramp bounds.
func budgetScale(mcw, rampMin, rampMax int) float64 {
	if rampMin <= 0 {
		rampMin = DefaultRampMin
	}
	if rampMax <= rampMin {
		rampMax = DefaultRampMax
	}
	if mcw <= rampMin {
		return 0
	}
	if mcw >= rampMax {
		return 1
	}
	return float64(mcw-rampMin) / float64(rampMax-rampMin)
}

// resolvedShares is the AT split plus whether summaries are enabled.
type resolvedShares struct {
	reserved  float64
	verbatim  float64
	compress  float64
	summaryOn bool
	warnings  []string
}

// SimpleSplit is the Simple-mode AT allocation as fractions of AT. The
// connection editor reads this instead of re-implementing the formula.
type SimpleSplit struct {
	Reserved    float64 `json:"reserved"`
	Verbatim    float64 `json:"verbatim"`
	Compression float64 `json:"compression"`
	Summary     float64 `json:"summary"`
	Scale       float64 `json:"scale"`
	SummaryOn   bool    `json:"summary_on,omitempty"`
}

// SimpleShares computes the Simple/Traditional split for one MCW. The caller
// supplies the connection budget fields (preset, ramp bounds) and the profile
// compression key; explicit Advanced shares and mode are ignored.
func SimpleShares(mcw int, cfg defaults.Budget) SimpleSplit {
	if mcw <= 0 {
		mcw = DefaultMaxWindow
	}
	simple := cfg
	simple.Mode = "simple"
	simple.Shares = defaults.BudgetShares{}
	shares := resolveShares(mcw, simple)
	summary := 0.0
	if shares.summaryOn {
		summary = 1 - shares.reserved - shares.verbatim - shares.compress
		if summary < 0 {
			summary = 0
		}
	}
	return SimpleSplit{
		Reserved:    shares.reserved,
		Verbatim:    shares.verbatim,
		Compression: shares.compress,
		Summary:     summary,
		Scale:       budgetScale(mcw, cfg.RampMin, cfg.RampMax),
		SummaryOn:   shares.summaryOn,
	}
}

// explicitShares returns Advanced shares only when all three are present and
// the split fits inside AT. Partial or over-100 shares are invalid.
func explicitShares(sh defaults.BudgetShares) (reserved, verbatim, compression float64, ok bool) {
	if sh.Reserved == nil || sh.Verbatim == nil || sh.Compression == nil {
		return 0, 0, 0, false
	}
	reserved, verbatim, compression = *sh.Reserved, *sh.Verbatim, *sh.Compression
	if reserved < 0 || verbatim < 0 || compression < 0 ||
		reserved+verbatim+compression > 1 {
		return 0, 0, 0, false
	}
	return reserved, verbatim, compression, true
}

// applySimplePreset rewrites the default formula for Traditional.
func applySimplePreset(out *resolvedShares, preset string) {
	if preset != "traditional" {
		return
	}
	out.compress = 0
	out.summaryOn = false
	out.verbatim = 1 - out.reserved
}

// resolveShares applies Simple/Traditional formulas and Advanced overrides.
// Advanced is all-or-nothing: incomplete or over-100 explicit shares fall back
// to the stored Simple preset and report a warning.
func resolveShares(mcw int, cfg defaults.Budget) resolvedShares {
	s := budgetScale(mcw, cfg.RampMin, cfg.RampMax)
	out := resolvedShares{
		reserved:  0.15 + 0.05*s,
		verbatim:  0.55 - 0.10*s,
		compress:  0.20 + 0.05*s,
		summaryOn: true,
	}
	mode := strings.ToLower(strings.TrimSpace(cfg.Mode))
	if mode == "" {
		mode = "simple"
	}
	preset := strings.ToLower(strings.TrimSpace(cfg.Preset))
	if mode == "advanced" {
		reserved, verbatim, compression, ok := explicitShares(cfg.Shares)
		if ok {
			out.reserved = reserved
			out.verbatim = verbatim
			out.compress = compression
			out.summaryOn = true
		} else {
			applySimplePreset(&out, preset)
			out.warnings = append(out.warnings,
				"advanced shares incomplete or over 100%; using the Simple split")
		}
	} else {
		applySimplePreset(&out, preset)
	}
	if strings.EqualFold(strings.TrimSpace(cfg.Compression), "off") {
		out.compress = 0
	}
	if out.reserved < 0 {
		out.reserved = 0
	}
	if out.verbatim < 0 {
		out.verbatim = 0
	}
	if out.compress < 0 {
		out.compress = 0
	}
	if out.reserved+out.verbatim+out.compress > 1 {
		over := out.reserved + out.verbatim + out.compress - 1
		if out.compress >= over {
			out.compress -= over
		} else {
			over -= out.compress
			out.compress = 0
			if out.verbatim >= over {
				out.verbatim -= over
			} else {
				out.verbatim = 0
				out.reserved = 1
			}
		}
		out.warnings = append(out.warnings, "budget shares exceeded 100%; clamped")
	}
	return out
}

// LoreBudgetFor is the configured lore ceiling: the smaller non-zero side of
// `lore_tokens` (0..64000) and `lore_percent` (0..80) x MCW, rounded to the
// nearest token. Both zero means uncapped (0). The engine and the Settings /
// preview path share this one formula.
func LoreBudgetFor(mcw int, cfg defaults.Budget) int {
	if mcw <= 0 {
		mcw = DefaultMaxWindow
	}
	tokens := clampInt(cfg.LoreTokens, 0, 64000)
	percent := clampInt(cfg.LorePercent, 0, 80)
	caps := make([]int, 0, 2)
	if tokens > 0 {
		caps = append(caps, tokens)
	}
	if percent > 0 {
		caps = append(caps, int(math.Round(float64(mcw*percent)/100)))
	}
	if len(caps) == 0 {
		return 0
	}
	min := caps[0]
	for _, cap := range caps[1:] {
		if cap < min {
			min = cap
		}
	}
	return min
}

// PlanBudget computes the budget report for one pull.
func PlanBudget(mcw int, cfg defaults.Budget, hard BudgetHard, loreBudget, loreOverage int) BudgetReport {
	if mcw <= 0 {
		mcw = DefaultMaxWindow
	}
	shares := resolveShares(mcw, cfg)
	at := mcw - hard.Instruct - hard.CurrentTurn - hard.Recent - hard.Lore
	if at < 0 {
		at = 0
	}
	report := BudgetReport{
		Mode:        normalizedBudgetMode(cfg.Mode),
		Preset:      normalizedBudgetPreset(cfg.Preset),
		Compression: normalizedCompression(cfg.Compression),
		MCW:         mcw,
		Scale:       math.Round(budgetScale(mcw, cfg.RampMin, cfg.RampMax)*1000) / 1000,
		Hard:        hard,
		LoreBudget:  loreBudget,
		LoreOverage: loreOverage,
		AT:          at,
		SummaryOn:   shares.summaryOn,
		Warnings:    append([]string(nil), shares.warnings...),
	}
	report.Targets = BudgetTargets{
		Reserved:    int(math.Round(shares.reserved * float64(at))),
		Verbatim:    int(math.Round(shares.verbatim * float64(at))),
		Compression: int(math.Round(shares.compress * float64(at))),
	}
	if shares.summaryOn {
		report.Targets.Summary = at - report.Targets.Reserved - report.Targets.Verbatim - report.Targets.Compression
		if report.Targets.Summary < 0 {
			report.Targets.Summary = 0
		}
	}

	hardSum := hard.Instruct + hard.CurrentTurn + hard.Recent + hard.Lore
	// INSTRUCT + CT is the protected minimum: no allocator choice can make the
	// prompt fit. Report the components so the user knows what to trim.
	if hard.Instruct+hard.CurrentTurn > mcw {
		report.HardError = fmt.Sprintf(
			"prompt cannot fit: instructions use %d tokens, the current turn uses %d, and the context window is %d. Reduce instruction text or the current turn (or raise the window)",
			hard.Instruct, hard.CurrentTurn, mcw)
	}
	if report.HardError == "" {
		switch {
		case hardSum > mcw:
			report.Warnings = append(report.Warnings, fmt.Sprintf(
				"hard requirements use %d of %d tokens; history has no room and every turn will rebuild", hardSum, mcw))
		case at == 0:
			report.Warnings = append(report.Warnings, fmt.Sprintf(
				"hard requirements use all %d tokens; history has no room", mcw))
		case at < mcw/10:
			report.Warnings = append(report.Warnings, fmt.Sprintf(
				"history budget is only %d of %d tokens (%d%%)", at, mcw, at*100/mcw))
		}
	}
	if loreOverage > 0 {
		report.Warnings = append(report.Warnings, fmt.Sprintf(
			"lore is %d tokens over its budget; AT accounts for the overage", loreOverage))
	}
	return report
}

func normalizedBudgetMode(mode string) string {
	if strings.EqualFold(strings.TrimSpace(mode), "advanced") {
		return "advanced"
	}
	return "simple"
}

func normalizedBudgetPreset(preset string) string {
	if strings.EqualFold(strings.TrimSpace(preset), "traditional") {
		return "traditional"
	}
	return "balanced"
}

func normalizedCompression(profile string) string {
	switch strings.ToLower(strings.TrimSpace(profile)) {
	case compressor.ProfileOff:
		return compressor.ProfileOff
	case compressor.ProfileLight, "low":
		return compressor.ProfileLight
	case compressor.ProfileStrong, "high":
		return compressor.ProfileStrong
	case compressor.ProfileCustom:
		return compressor.ProfileCustom
	default:
		return compressor.ProfileBalanced
	}
}

// CompressionKeep maps a profile to the fraction of tokens kept by the
// compressor. Off returns 0. The mapping itself lives in the compressor
// package so the browser, server worker, and budget plan cannot drift.
func CompressionKeep(profile string) float64 {
	return compressor.KeepForProfile(profile, 0)
}

// AutoRebuildTurns is the plan's default cadence.
func AutoRebuildTurns(mcw int) int {
	rb := (mcw + 2000) / 4000
	return clampInt(rb, 4, 32)
}
