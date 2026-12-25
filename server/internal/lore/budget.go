package lore

import (
	"fmt"
	"math"
	"sort"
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
}

// CountFunc measures rendered prompt text. A nil CountFunc falls back to rune
// count.
type CountFunc func(string) int

// AppendItem is one living append candidate; Updated marks a correction that
// supersedes an earlier reference and always appends even over cap.
type AppendItem struct {
	Entry   Entry
	Updated bool
}

// SelectionInput is one pull's lore candidates plus the resolved budget.
type SelectionInput struct {
	Budget    BudgetConfig
	Baked     []Entry
	Transient []Entry
	Appends   []AppendItem
	Count     CountFunc
}

// Selection is the selected lore placement plus token accounting and warnings.
// BakedTokens/TransientTokens/AppendTokens are rendered token counts (header
// inclusive where present); LB is their sum (actual lore usage). The regular/
// ignore split carries the rendered cost of each class so budget accounting can
// exclude ignore_budget entries from ceiling and append-cap pools while still
// counting them in LB.
type Selection struct {
	Baked           []Entry
	Transient       []Entry
	Appends         []AppendItem
	Deferred        []Entry
	Dropped         []string
	LB              int
	Ceiling         int
	BakedTokens     int
	TransientTokens int
	AppendTokens    int
	// Regular*Tokens are rendered costs of regular entries only (the pool
	// usage); Ignore*Tokens are rendered costs of ignore_budget entries.
	RegularBakedTokens     int
	RegularTransientTokens int
	RegularAppendTokens    int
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

// sortAppends orders append candidates: ignore_budget first, then priority
// ascending, then tag ascending (input order breaks remaining ties).
func sortAppends(items []AppendItem) []AppendItem {
	ordered := append([]AppendItem(nil), items...)
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i].Entry, ordered[j].Entry
		if a.IgnoreBudget != b.IgnoreBudget {
			return a.IgnoreBudget
		}
		if a.Priority != b.Priority {
			return a.Priority < b.Priority
		}
		return ReadOrderLess(a, b)
	})
	return ordered
}

// Select applies the lore budget pool to one pull's candidates.
//
// IgnoreBudget entries are pulled first in every placement, never trimmed, and
// exempt from the ceiling; they still count toward LB and are bounded only by
// MCW (scroll handles the MCW hard error). Without overage, regular baked,
// transient, and living appends share the ceiling pool: baked fills its soft
// share first, appends take their configured cap and shared room, transient
// takes the remaining room (yielding to appends and possibly exceeding its own
// soft share), and any leftover returns to baked. Over-cap regular appends are
// deferred; Updated appends always append. With AllowOverage the pool/ceiling is
// relaxed and only configured append sides limit appends. A zero ceiling means
// uncapped.
func Select(in SelectionInput) Selection {
	count := in.Count
	if count == nil {
		count = runeCount
	}
	cfg := in.Budget
	out := Selection{Ceiling: LoreBudgetFor(cfg.MCW, cfg.Tokens, cfg.Percent)}
	finite := out.Ceiling > 0

	ignoreBaked, regularBaked := splitIgnoreBudget(in.Baked)
	ignoreTransient, regularTransient := splitIgnoreBudget(in.Transient)
	sortedBaked := sortBaked(regularBaked)
	sortedTransient := sortTransient(regularTransient)
	sortedAppends := sortAppends(in.Appends)

	bakedSelected := make([]bool, len(sortedBaked))
	transientSelected := make([]bool, len(sortedTransient))
	var selectedAppends []AppendItem
	var deferred []Entry

	selectedBakedWith := func(extra int) []Entry {
		list := make([]Entry, 0, len(sortedBaked))
		for i, e := range sortedBaked {
			if bakedSelected[i] || i == extra {
				list = append(list, e)
			}
		}
		return list
	}
	selectedTransientWith := func(extra int) []Entry {
		list := make([]Entry, 0, len(sortedTransient))
		for i, e := range sortedTransient {
			if transientSelected[i] || i == extra {
				list = append(list, e)
			}
		}
		return list
	}

	overageMode := cfg.AllowOverage
	appendUsed := 0
	if finite && !overageMode {
		// Trim mode: shared pool with a soft baked share.
		transientPercent := clampInt(cfg.TransientPercent, 0, 100)
		softBakedShare := out.Ceiling * (100 - transientPercent) / 100

		bakedUsed := 0
		for i := range sortedBaked {
			cost := count(RenderBaked(selectedBakedWith(i)))
			if cost <= softBakedShare {
				bakedSelected[i] = true
				bakedUsed = cost
			}
		}

		// Append allowance is owned by AppendCapFor: configured sides plus the
		// remaining shared pool after regular baked usage (transient is selected
		// after appends and yields to them). ignore_budget items are exempt.
		cfgAppendCap := AppendCapFor(cfg, out.Ceiling, bakedUsed, 0)
		for _, item := range sortedAppends {
			cost := count(RenderAppend(item))
			if item.Entry.IgnoreBudget {
				selectedAppends = append(selectedAppends, item)
				continue
			}
			if item.Updated {
				selectedAppends = append(selectedAppends, item)
				appendUsed += cost
				continue
			}
			if appendUsed+cost <= cfgAppendCap {
				selectedAppends = append(selectedAppends, item)
				appendUsed += cost
			} else {
				deferred = append(deferred, item.Entry)
			}
		}

		transientCap := out.Ceiling - bakedUsed - appendUsed
		if transientCap < 0 {
			transientCap = 0
		}
		transientUsed := 0
		for i := range sortedTransient {
			cost := count(RenderTransient(selectedTransientWith(i)))
			if cost <= transientCap {
				transientSelected[i] = true
				transientUsed = cost
			}
		}

		// Leftover ceiling returns to baked entries that missed the soft share
		// or didn't fit yet.
		bakedLimit := out.Ceiling - transientUsed - appendUsed
		for i := range sortedBaked {
			if bakedSelected[i] {
				continue
			}
			cost := count(RenderBaked(selectedBakedWith(i)))
			if cost <= bakedLimit {
				bakedSelected[i] = true
				bakedUsed = cost
			}
		}
	} else {
		// Overage or uncapped: no shared pool trim for baked and transient;
		// only configured append sides (and Updated bypass) govern appends.
		for i := range sortedBaked {
			bakedSelected[i] = true
		}
		for i := range sortedTransient {
			transientSelected[i] = true
		}
		cfgAppendCap := AppendCapFor(cfg, out.Ceiling, 0, 0)
		for _, item := range sortedAppends {
			cost := count(RenderAppend(item))
			if item.Entry.IgnoreBudget {
				selectedAppends = append(selectedAppends, item)
				continue
			}
			if item.Updated {
				selectedAppends = append(selectedAppends, item)
				appendUsed += cost
				continue
			}
			if appendUsed+cost <= cfgAppendCap {
				selectedAppends = append(selectedAppends, item)
				appendUsed += cost
			} else {
				deferred = append(deferred, item.Entry)
			}
		}
	}

	var selectedBaked []Entry
	for i, e := range sortedBaked {
		if bakedSelected[i] {
			selectedBaked = append(selectedBaked, e)
		}
	}
	var selectedTransient []Entry
	for i, e := range sortedTransient {
		if transientSelected[i] {
			selectedTransient = append(selectedTransient, e)
		}
	}

	allBaked := append(append([]Entry{}, ignoreBaked...), selectedBaked...)
	if len(allBaked) > 0 {
		out.Baked = sortBaked(allBaked)
	}
	allTransient := append(append([]Entry{}, ignoreTransient...), selectedTransient...)
	if len(allTransient) > 0 {
		out.Transient = sortTransient(allTransient)
	}
	if len(selectedAppends) > 0 {
		out.Appends = selectedAppends
	}
	if len(deferred) > 0 {
		out.Deferred = deferred
	}

	// Dropped names: regular entries trimmed from baked then transient, in
	// render order. Synthesized entries fall back to id/tag diagnostics.
	for i, e := range sortedBaked {
		if !bakedSelected[i] {
			out.Dropped = append(out.Dropped, EntryName(e))
		}
	}
	for i, e := range sortedTransient {
		if !transientSelected[i] {
			out.Dropped = append(out.Dropped, EntryName(e))
		}
	}

	if len(out.Baked) > 0 {
		out.BakedTokens = count(RenderBaked(out.Baked))
	}
	if len(out.Transient) > 0 {
		out.TransientTokens = count(RenderTransient(out.Transient))
	}
	for _, item := range out.Appends {
		out.AppendTokens += count(RenderAppend(item))
	}
	out.LB = out.BakedTokens + out.TransientTokens + out.AppendTokens
	out.Overage = cfg.AllowOverage && out.Ceiling > 0 && out.LB > out.Ceiling

	// Regular-only pool usage and ignore_budget contribution, rendered with the
	// same functions as the pool math above.
	if len(selectedBaked) > 0 {
		out.RegularBakedTokens = count(RenderBaked(selectedBaked))
	}
	if len(selectedTransient) > 0 {
		out.RegularTransientTokens = count(RenderTransient(selectedTransient))
	}
	out.RegularAppendTokens = appendUsed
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
	if len(out.Deferred) > 0 {
		names := make([]string, 0, len(out.Deferred))
		for _, e := range out.Deferred {
			names = append(names, EntryName(e))
		}
		out.Warnings = append(out.Warnings, "lore append deferred: "+strings.Join(names, ", "))
	}
	if out.Ceiling > 0 && out.LB > out.Ceiling {
		out.Warnings = append(out.Warnings, fmt.Sprintf(
			"lore over budget: %d of %d tokens", out.LB, out.Ceiling))
	}
	return out
}
