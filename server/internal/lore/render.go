package lore

import (
	"fmt"
	"sort"
	"strings"
	"unicode"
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

// TrimText takes empty lines off the start and blanks off the end. The indent of
// the first of several lines stays: in a table or a drawing the spaces matter.
func TrimText(text string) string {
	text = strings.TrimRightFunc(text, unicode.IsSpace)
	if !strings.Contains(strings.TrimSpace(text), "\n") {
		return strings.TrimSpace(text)
	}
	start := len(text) - len(strings.TrimLeftFunc(text, unicode.IsSpace))
	return text[strings.LastIndexByte(text[:start], '\n')+1:]
}

// RenderEntryText renders the entry's description, with {{self}} expanded for
// universe and character books. A character entry (Character non-empty) is prefixed
// with "Character / Name:\n" using the entry's Name.
func RenderEntryText(e Entry) string {
	text := e.Description
	if e.selfExpands() {
		text = expandSelf(text, e.Self)
	}
	text = TrimText(text)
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
// -> read order, each with its tag line and rendered text. Of equal priority the
// starred ones come last, in the order of their list.
func RenderTransient(entries []Entry) string {
	if len(entries) == 0 {
		return ""
	}
	ordered := sortByPriority(entries)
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

// RenderAppendEntry renders one entry that joins between rebuilds: tag line,
// then effective text.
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

// pickLess is the order entries are chosen in when room runs out: by priority,
// and those found by relevance after all others, best first.
func pickLess(a, b Entry) bool {
	if a.Rank != b.Rank {
		return a.Rank == 0 || b.Rank != 0 && a.Rank < b.Rank
	}
	if a.Priority != b.Priority {
		return a.Priority < b.Priority
	}
	return ReadOrderLess(a, b)
}

func sortForPick(entries []Entry) []Entry {
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool { return pickLess(ordered[i], ordered[j]) })
	return ordered
}

func sortByPriority(entries []Entry) []Entry {
	ordered := append([]Entry(nil), entries...)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Priority != ordered[j].Priority {
			return ordered[i].Priority < ordered[j].Priority
		}
		if a, b := ordered[i].Note, ordered[j].Note; a != b {
			return b != 0 && (a == 0 || a < b)
		}
		return ReadOrderLess(ordered[i], ordered[j])
	})
	return ordered
}
