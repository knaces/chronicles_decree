package lore

import (
	"fmt"
	"sort"
	"strings"
)

// BakedHeader heads the consolidated references block. Budget accounting in
// selection charges it, so renderer and selector share this constant.
const BakedHeader = "# References"

// TransientHeader heads the late dynamic references block.
const TransientHeader = "# Dynamic references"

// EntryName returns the diagnostic display name for one entry: its Name,
// falling back to ID and tag for synthesized entries with a blank name.
func EntryName(e Entry) string {
	if name := strings.TrimSpace(e.Name); name != "" {
		return name
	}
	if id := strings.TrimSpace(e.ID); id != "" {
		return id
	}
	return e.Tag()
}

// RenderEntryText renders the entry's description, with {{self}} expanded for
// universe and character books. A character entry (Character non-empty) is prefixed
// with "Character / Name:\n" using the entry's Name.
func RenderEntryText(e Entry) string {
	text := e.Description
	if selfExpands(e.Home) {
		text = expandSelf(text, e.Self)
	}
	text = strings.TrimSpace(text)
	if character := strings.TrimSpace(e.Character); character != "" {
		prefix := character
		if name := strings.TrimSpace(e.Name); name != "" {
			prefix += " / " + name
		}
		return prefix + ":\n" + text
	}
	return text
}

// renderTagLine returns the tag line that lets a later update name its entry.
// A character entry has none: its "Character / Name:" heading already
// identifies it, and its tag is a raw storage id.
func renderTagLine(e Entry) string {
	if strings.TrimSpace(e.Character) != "" {
		return ""
	}
	return e.Tag() + "\n"
}

// RenderBaked renders the single consolidated references block: grouped under
// "## G#" (G1..G5), entries ordered group -> priority -> id, each with its tag
// line (character entries: their heading) then rendered text. Empty when nothing triggered.
func RenderBaked(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := sortBaked(entries)
	var b strings.Builder
	b.WriteString(BakedHeader)
	group := ""
	for _, e := range ordered {
		if g := GroupID(e.Home); g != group {
			group = g
			b.WriteString("\n\n## ")
			b.WriteString(g)
		}
		b.WriteString("\n\n")
		b.WriteString(renderTagLine(e))
		b.WriteString(RenderEntryText(e))
	}
	return b.String()
}

// RenderTransient renders the late transient block: entries ordered priority
// -> read order, then the starred notes in the order the user set, each with
// its tag line and rendered text.
func RenderTransient(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := sortByPriority(entries)
	sort.SliceStable(ordered, func(i, j int) bool {
		a, b := ordered[i].Note, ordered[j].Note
		return b != 0 && (a == 0 || a < b)
	})
	var b strings.Builder
	b.WriteString(TransientHeader)
	for _, e := range ordered {
		b.WriteString("\n\n")
		b.WriteString(renderTagLine(e))
		b.WriteString(RenderEntryText(e))
	}
	return b.String()
}

func renderAppendEntry(e Entry, update int) string {
	text := RenderEntryText(e)
	switch {
	case update == 1:
		text = "(Updated) " + text
	case update > 1:
		text = fmt.Sprintf("(Updated %d, replaces all earlier versions) %s", update, text)
	}
	return renderTagLine(e) + text
}

// RenderAppend renders one living reference appended to the scroll block:
// tag line then effective text. Updated items render as an update directive.
func RenderAppend(item AppendItem) string {
	update := 0
	if item.Updated {
		update = 1
	}
	return renderAppendEntry(item.Entry, update)
}

// RenderAppendEntry renders a plain living append for one entry.
func RenderAppendEntry(e Entry) string {
	return renderAppendEntry(e, 0)
}

// RenderUpdate renders an append that supersedes the reference's earlier
// content: tag line, a mark, then the effective text. update counts the updates
// of the entry since the last build; from the second on, the mark says that this
// copy is the one that counts.
func RenderUpdate(e Entry, update int) string {
	return renderAppendEntry(e, update)
}

// UniqueByTag keeps the first entry per tag while marking tags in seen. Pass
// a shared map across baked, append, and transient lists to dedupe tags
// across placements; a nil map dedupes within entries only.
func UniqueByTag(entries []Entry, seen map[string]bool) []Entry {
	if seen == nil {
		seen = make(map[string]bool, len(entries))
	}
	out := make([]Entry, 0, len(entries))
	for _, e := range entries {
		tag := e.Tag()
		if seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, e)
	}
	return out
}

// Dedupe dedupes tags across placement lists in order, keeping the first
// occurrence. The result has one slice per input list.
func Dedupe(lists ...[]Entry) [][]Entry {
	seen := make(map[string]bool)
	out := make([][]Entry, len(lists))
	for i, list := range lists {
		out[i] = UniqueByTag(list, seen)
	}
	return out
}

// DedupeTags is an alias for Dedupe.
func DedupeTags(lists ...[]Entry) [][]Entry {
	return Dedupe(lists...)
}

// ReadOrderLess orders entries of equal priority: by group, then as read. Tags
// break the remaining ties; comparing numbers as text would put R10 before R2.
func ReadOrderLess(a, b Entry) bool {
	if ga, gb := GroupID(a.Home), GroupID(b.Home); ga != gb {
		return ga < gb
	}
	if a.Order != b.Order {
		return a.Order < b.Order
	}
	return a.Tag() < b.Tag()
}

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
		return ReadOrderLess(ordered[i], ordered[j])
	})
	return ordered
}

func sortByPriority(entries []Entry) []Entry {
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		return ReadOrderLess(ordered[i], ordered[j])
	})
	return ordered
}
