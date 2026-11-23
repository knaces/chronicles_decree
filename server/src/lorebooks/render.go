package lorebooks

import (
	"fmt"
	"sort"
	"strings"
)

// RenderBaked renders the single consolidated references block used in
// the static section after a rebuild. Empty when nothing triggered.
func RenderBaked(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := sortBaked(entries)

	var b strings.Builder
	b.WriteString("# References\n")
	group := ""
	for _, e := range ordered {
		g := GroupID(e.Home)
		if g != group {
			group = g
			b.WriteString("\n## ")
			b.WriteString(g)
			b.WriteString("\n")
		}
		b.WriteString("\n### R")
		fmt.Fprintf(&b, "%d", e.ID)
		b.WriteString("\n")
		b.WriteString(strings.TrimSpace(e.EffectiveText()))
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// SelectBaked returns the baked entries that fit maxTokens in render order.
// maxTokens < 0 means uncapped. It does not special-case IgnoreBudget; callers
// that need hard inserts select them first.
func SelectBaked(entries []Entry, count func(string) int, maxTokens int) ([]Entry, int, []string) {
	if len(entries) == 0 {
		return nil, 0, nil
	}
	if count == nil {
		count = runeCount
	}
	ordered := sortBaked(entries)
	used := count("# References\n")
	group := ""
	var selected []Entry
	var dropped []string
	for _, e := range ordered {
		g := GroupID(e.Home)
		var entry strings.Builder
		if g != group {
			entry.WriteString("\n## ")
			entry.WriteString(g)
			entry.WriteString("\n")
		}
		entry.WriteString("\n### R")
		fmt.Fprintf(&entry, "%d", e.ID)
		entry.WriteString("\n")
		entry.WriteString(strings.TrimSpace(e.EffectiveText()))
		entry.WriteString("\n")

		cost := count(entry.String())
		if maxTokens >= 0 && used+cost > maxTokens {
			dropped = append(dropped, e.Name)
			continue
		}
		selected = append(selected, e)
		used += cost
		group = g
	}
	if len(selected) == 0 {
		return nil, 0, dropped
	}
	return selected, used, dropped
}

// RenderBakedLimit renders the consolidated baked block within maxTokens.
// IgnoreBudget entries are pulled first and always included; regular entries
// fit in whatever remains. Dropped names are the regular entries that did not
// fit.
func RenderBakedLimit(entries []Entry, count func(string) int, maxTokens int) (string, int, []string) {
	ignore, regular := splitIgnoreBudget(entries)
	ignoreSel, ignoreUsed, _ := SelectBaked(ignore, count, -1)
	regularCap := maxTokens
	if regularCap >= 0 && len(ignoreSel) > 0 {
		// The ignore selection already paid for the shared header; the regular
		// selector will count it again.
		regularCap -= ignoreUsed - count("# References\n")
		if regularCap < 0 {
			regularCap = 0
		}
	}
	regularSel, _, dropped := SelectBaked(regular, count, regularCap)
	selected := append(append([]Entry{}, ignoreSel...), regularSel...)
	if len(selected) == 0 {
		return "", 0, dropped
	}
	text := RenderBaked(selected)
	return text, count(text), dropped
}

// RenderAppend renders one living reference appended to the scroll
// block: a compact tag line followed by the data.
func RenderAppend(e Entry) string {
	return e.Tag() + "\n" + strings.TrimSpace(e.EffectiveText())
}

// RenderUpdate is an append that supersedes the reference's earlier
// content (edits never rebuild the static block).
func RenderUpdate(e Entry) string {
	return e.Tag() + "\n(Updated) " + strings.TrimSpace(e.EffectiveText())
}

// RenderTransient renders the late transient block for entries that
// must not disturb the cached prefix (probability rolls and frequently
// edited notes). Ordered by priority then tag.
func RenderTransient(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := sortTransient(entries)
	var b strings.Builder
	b.WriteString("# Transient References\n")
	for _, e := range ordered {
		b.WriteString("\n")
		b.WriteString(e.Tag())
		b.WriteString("\n")
		b.WriteString(strings.TrimSpace(e.EffectiveText()))
		b.WriteString("\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// SelectTransient returns the transient entries that fit maxTokens in render
// order. maxTokens < 0 means uncapped. It does not special-case IgnoreBudget.
func SelectTransient(entries []Entry, count func(string) int, maxTokens int) ([]Entry, int, []string) {
	if len(entries) == 0 {
		return nil, 0, nil
	}
	if count == nil {
		count = runeCount
	}
	ordered := sortTransient(entries)
	used := count("# Transient References\n")
	var selected []Entry
	var dropped []string
	for _, e := range ordered {
		cost := count("\n" + e.Tag() + "\n" + strings.TrimSpace(e.EffectiveText()) + "\n")
		if maxTokens >= 0 && used+cost > maxTokens {
			dropped = append(dropped, e.Name)
			continue
		}
		selected = append(selected, e)
		used += cost
	}
	if len(selected) == 0 {
		return nil, 0, dropped
	}
	return selected, used, dropped
}

// RenderTransientLimit renders the late transient section within maxTokens.
// IgnoreBudget entries are pulled first and always included; regular entries
// fit in whatever remains.
func RenderTransientLimit(entries []Entry, count func(string) int, maxTokens int) (string, int, []string) {
	ignore, regular := splitIgnoreBudget(entries)
	ignoreSel, ignoreUsed, _ := SelectTransient(ignore, count, -1)
	regularCap := maxTokens
	if regularCap >= 0 && len(ignoreSel) > 0 {
		regularCap -= ignoreUsed - count("# Transient References\n")
		if regularCap < 0 {
			regularCap = 0
		}
	}
	regularSel, _, dropped := SelectTransient(regular, count, regularCap)
	selected := append(append([]Entry{}, ignoreSel...), regularSel...)
	if len(selected) == 0 {
		return "", 0, dropped
	}
	text := RenderTransient(selected)
	return text, count(text), dropped
}

func runeCount(s string) int { return len([]rune(s)) }

func sortBaked(entries []Entry) []Entry {
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		gi, gj := GroupID(ordered[i].Home), GroupID(ordered[j].Home)
		if gi != gj {
			return gi < gj
		}
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].ID < ordered[j].ID
	})
	return ordered
}

func sortTransient(entries []Entry) []Entry {
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].Tag() < ordered[j].Tag()
	})
	return ordered
}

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
