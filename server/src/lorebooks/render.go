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

// RenderBakedLimit renders the consolidated baked block while keeping the
// rendered text within maxTokens. Entries are considered in the normal
// group/priority/id order (lower numeric priority first); equal-priority
// entries may appear in any stable order. IgnoreBudget entries are always
// included. The returned dropped names are the entries that did not fit.
func RenderBakedLimit(entries []Entry, count func(string) int, maxTokens int) (string, int, []string) {
	if len(entries) == 0 {
		return "", 0, nil
	}
	if count == nil {
		count = func(s string) int { return len([]rune(s)) }
	}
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

	var b strings.Builder
	b.WriteString("# References\n")
	used := count("# References\n")
	group := ""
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
		if maxTokens >= 0 && !e.IgnoreBudget && used+cost > maxTokens {
			dropped = append(dropped, e.Name)
			continue
		}
		b.WriteString(entry.String())
		used += cost
		group = g
	}
	if used <= count("# References\n") {
		return "", 0, dropped
	}
	return strings.TrimRight(b.String(), "\n"), used, dropped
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
// RenderTransientLimit renders the late transient section while keeping the
// rendered text within maxTokens. IgnoreBudget entries are always included and
// count toward actual usage. Returned dropped names did not fit.
func RenderTransientLimit(entries []Entry, count func(string) int, maxTokens int) (string, int, []string) {
	if len(entries) == 0 {
		return "", 0, nil
	}
	if count == nil {
		count = func(s string) int { return len([]rune(s)) }
	}
	ordered := append([]Entry(nil), entries...)

	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].Tag() < ordered[j].Tag()
	})
	var b strings.Builder
	b.WriteString("# Transient References\n")
	used := count("# Transient References\n")
	var dropped []string
	for _, e := range ordered {
		var entry strings.Builder
		entry.WriteString("\n")
		entry.WriteString(e.Tag())
		entry.WriteString("\n")
		entry.WriteString(strings.TrimSpace(e.EffectiveText()))
		entry.WriteString("\n")

		cost := count(entry.String())
		if maxTokens >= 0 && !e.IgnoreBudget && used+cost > maxTokens {
			dropped = append(dropped, e.Name)
			continue
		}
		b.WriteString(entry.String())
		used += cost
	}
	if used <= count("# Transient References\n") {
		return "", 0, dropped
	}
	text := strings.TrimRight(b.String(), "\n")
	return text, count(text), dropped
}

// RenderTransient renders the late transient section ordered by priority.
func RenderTransient(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ordered[i].Tag() < ordered[j].Tag()
	})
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
