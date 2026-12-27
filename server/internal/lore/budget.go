package lore

import (
	"fmt"
	"math"
	"strings"
)

// LoreBudgetFor is the configured lore ceiling: the smaller non-zero side of
// lore_tokens (clamped 0..64000) and lore_percent (clamped 0..80) x MCW,
// rounded to the nearest token. Both sides zero means uncapped (0).
func LoreBudgetFor(mcw, tokens, percent int) int {
	tokens = clampInt(tokens, 0, 64000)
	percent = clampInt(percent, 0, 80)
	caps := make([]int, 0, 2)
	if tokens > 0 {
		caps = append(caps, tokens)
	}
	if percent > 0 {
		side := int(math.Round(float64(percent) * float64(mcw) / 100))
		if side < 0 {
			side = 0
		}
		caps = append(caps, side)
	}
	if len(caps) == 0 {
		return 0
	}
	lowest := caps[0]
	for _, value := range caps[1:] {
		if value < lowest {
			lowest = value
		}
	}
	return lowest
}

// IsUncapped reports whether both lore ceiling sides are effectively zero
// after clamping (no configured ceiling).
func IsUncapped(tokens, percent int) bool {
	return clampInt(tokens, 0, 64000) == 0 && clampInt(percent, 0, 80) == 0
}

// BudgetConfig is the resolved lore budget input for one pull.
type BudgetConfig struct {
	MCW              int
	Tokens           int
	Percent          int
	TransientPercent int
	AppendTokens     int
	AppendPercent    int
	AllowOverage     bool
	// Ceiling is an exact ceiling that replaces Tokens and Percent when set.
	Ceiling int
}

// CountFunc measures rendered prompt text. A nil CountFunc falls back to rune
// count.
type CountFunc func(string) int

// SelectionInput is one pull's lore candidates plus the resolved budget.
type SelectionInput struct {
	Budget    BudgetConfig
	Baked     []Entry
	Transient []Entry
	Count     CountFunc
}

// Selection is the selected lore placement plus token accounting and warnings.
// BakedTokens/TransientTokens are rendered token counts (header
// inclusive where present); LB is their sum (actual lore usage). The regular/
// ignore split carries the rendered cost of each class so budget accounting can
// exclude ignore_budget entries from the ceiling pool while still
// counting them in LB.
type Selection struct {
	Baked           []Entry
	Transient       []Entry
	Dropped         []string
	LB              int
	Ceiling         int
	BakedTokens     int
	TransientTokens int
	// Regular*Tokens are rendered costs of regular entries only (the pool
	// usage); Ignore*Tokens are rendered costs of ignore_budget entries.
	RegularBakedTokens     int
	RegularTransientTokens int
	IgnoreBakedTokens      int
	IgnoreTransientTokens  int
	IgnoreTokens           int
	Warnings               []string
	Overage                bool
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func runeCount(s string) int { return len([]rune(s)) }

func splitIgnoreBudget(entries []Entry) (ignore, regular []Entry) {
	for _, e := range entries {
		if e.IgnoreBudget {
			ignore = append(ignore, e)
		} else {
			regular = append(regular, e)
		}
	}
	return ignore, regular
}

// AppendCap resolves the configured append budget sides. The cap is always
// finite: sides are append_tokens (clamped 0..64000, 0 ignored) and
// append_percent (clamped 0..100, share of the ceiling, or MCW when the
// ceiling is uncapped). No configured side means cap 0.
func AppendCap(cfg BudgetConfig, ceiling int) int {
	tokens := clampInt(cfg.AppendTokens, 0, 64000)
	percent := clampInt(cfg.AppendPercent, 0, 100)
	cap := -1
	if tokens > 0 {
		cap = tokens
	}
	if percent > 0 {
		base := ceiling
		if base <= 0 {
			base = cfg.MCW
		}
		pct := base * percent / 100
		if cap < 0 || pct < cap {
			cap = pct
		}
	}
	if cap < 0 {
		cap = 0
	}
	return cap
}

// AppendCapFor resolves the total regular-append token allowance for one pull:
// the configured append sides, additionally limited by the remaining shared
// lore pool (ceiling minus regular baked and regular transient usage) when a
// finite ceiling is in trim mode. ignore_budget entries are excluded from both
// sides and pool usage by callers. allow_lore_overage and an uncapped ceiling
// leave only the configured append sides.
func AppendCapFor(cfg BudgetConfig, ceiling, regularBaked, regularTransient int) int {
	cap := AppendCap(cfg, ceiling)
	if cfg.AllowOverage || ceiling <= 0 {
		return cap
	}
	remaining := ceiling - regularBaked - regularTransient
	if remaining < 0 {
		remaining = 0
	}
	if cap > remaining {
		cap = remaining
	}
	return cap
}

// Select applies the lore budget pool to one rebuild's candidates; the scroll
// engine places the entries that join between rebuilds, within AppendCapFor.
//
// IgnoreBudget entries are pulled first in every placement, never trimmed, and
// exempt from the ceiling; they still count toward LB and are bounded only by
// MCW (scroll handles the MCW hard error). Entries found by relevance are
// chosen last. Without overage, regular baked and
// transient share the ceiling pool: baked fills its soft share first, transient
// takes the remaining room (possibly exceeding its own soft share), and any
// leftover returns to baked. AllowOverage or a zero ceiling trims nothing.
func Select(in SelectionInput) Selection {
	count := in.Count
	if count == nil {
		count = runeCount
	}
	cfg := in.Budget
	out := Selection{Ceiling: LoreBudgetFor(cfg.MCW, cfg.Tokens, cfg.Percent)}
	if cfg.Ceiling > 0 {
		out.Ceiling = cfg.Ceiling
	}
	finite := out.Ceiling > 0

	ignoreBaked, regularBaked := splitIgnoreBudget(in.Baked)
	ignoreTransient, regularTransient := splitIgnoreBudget(in.Transient)
	// Entries are chosen by priority in every placement; only the rendered
	// baked block is grouped by book.
	baked := newPicker(sortForPick(regularBaked), RenderBaked, BakedHeader, true, count)
	transient := newPicker(sortForPick(regularTransient), RenderTransient, TransientHeader, false, count)
	if finite && !cfg.AllowOverage {
		transientPercent := clampInt(cfg.TransientPercent, 0, 100)
		baked.fill(out.Ceiling * (100 - transientPercent) / 100)
		transient.fill(out.Ceiling - baked.used())
		baked.fill(out.Ceiling - transient.used())
		// What relevance found takes only the room that is left.
		baked.ranked, transient.ranked = true, true
		baked.fill(out.Ceiling - transient.used())
		transient.fill(out.Ceiling - baked.used())
	} else {
		baked.all()
		transient.all()
	}

	// Dropped names: regular entries trimmed from baked then transient, in
	// priority order. Synthesized entries fall back to id/tag diagnostics.
	selectedBaked, droppedBaked := baked.split()
	selectedTransient, droppedTransient := transient.split()
	out.Dropped = append(droppedBaked, droppedTransient...)

	allBaked := append(append([]Entry{}, ignoreBaked...), selectedBaked...)
	if len(allBaked) > 0 {
		out.Baked = sortBaked(allBaked)
	}
	allTransient := append(append([]Entry{}, ignoreTransient...), selectedTransient...)
	if len(allTransient) > 0 {
		out.Transient = sortByPriority(allTransient)
	}
	if len(out.Baked) > 0 {
		out.BakedTokens = count(RenderBaked(out.Baked))
	}
	if len(out.Transient) > 0 {
		out.TransientTokens = count(RenderTransient(out.Transient))
	}
	out.LB = out.BakedTokens + out.TransientTokens
	out.Overage = cfg.AllowOverage && out.Ceiling > 0 && out.LB > out.Ceiling

	// Regular-only pool usage and ignore_budget contribution, rendered with the
	// same functions as the pool math above.
	if len(selectedBaked) > 0 {
		out.RegularBakedTokens = count(RenderBaked(selectedBaked))
	}
	if len(selectedTransient) > 0 {
		out.RegularTransientTokens = count(RenderTransient(selectedTransient))
	}
	if len(ignoreBaked) > 0 {
		out.IgnoreBakedTokens = count(RenderBaked(ignoreBaked))
	}
	if len(ignoreTransient) > 0 {
		out.IgnoreTransientTokens = count(RenderTransient(ignoreTransient))
	}
	out.IgnoreTokens = out.IgnoreBakedTokens + out.IgnoreTransientTokens

	if len(out.Dropped) > 0 {
		out.Warnings = append(out.Warnings, "lore trimmed to fit: "+strings.Join(out.Dropped, ", "))
	}
	if out.Ceiling > 0 && out.LB > out.Ceiling {
		out.Warnings = append(out.Warnings, fmt.Sprintf(
			"lore over budget: %d of %d tokens", out.LB, out.Ceiling))
	}
	return out
}
