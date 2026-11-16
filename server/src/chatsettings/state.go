package chatsettings

import (
	"encoding/json"
	"sort"
	"strings"
)

// State section placements. Volatile is the default: notes live close
// to attention and are cheap to re-render between rebuilds.
const (
	StateSectionStatic    = "static"
	StateSectionVolatile  = "volatile"
	StateSectionTransient = "transient"
)

// StateEntry is one named chat-state note. Names are stable references
// (unique per chat); Order then Name decide render order so entries do
// not move when a note is edited.
type StateEntry struct {
	Name    string `json:"name"`
	Note    string `json:"note,omitempty"`
	Text    string `json:"text"`
	Section string `json:"section,omitempty"`
	Order   int    `json:"order,omitempty"`
	Enabled *bool  `json:"enabled,omitempty"`
}

// SectionOr returns the entry's section, defaulting to volatile.
func (e StateEntry) SectionOr() string {
	switch e.Section {
	case StateSectionStatic, StateSectionTransient, StateSectionVolatile:
		return e.Section
	default:
		return StateSectionVolatile
	}
}

// IsEnabled reports the entry's enabled flag (default true).
func (e StateEntry) IsEnabled() bool {
	return e.Enabled == nil || *e.Enabled
}

// ParseState decodes the stored state entry array. Garbage and empty
// text both yield an empty list; validation happens on write.
func ParseState(raw string) []StateEntry {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var entries []StateEntry
	if err := json.Unmarshal([]byte(raw), &entries); err != nil {
		return nil
	}
	return entries
}

// StateEnabled reports the chat-level state toggle. An absent value
// means enabled.
func StateEnabled(settings map[string]string) bool {
	raw := strings.TrimSpace(settings[StateToggle])
	return !strings.EqualFold(raw, "false")
}

// RenderState renders one section's enabled entries. Empty renders as
// "" so callers can skip the block entirely.
func RenderState(entries []StateEntry, section string) string {
	ordered := make([]StateEntry, 0, len(entries))
	for _, entry := range entries {
		if !entry.IsEnabled() || entry.SectionOr() != section || strings.TrimSpace(entry.Text) == "" {
			continue
		}
		ordered = append(ordered, entry)
	}
	if len(ordered) == 0 {
		return ""
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Order != ordered[j].Order {
			return ordered[i].Order < ordered[j].Order
		}
		return ordered[i].Name < ordered[j].Name
	})
	var b strings.Builder
	b.WriteString("# State")
	for _, entry := range ordered {
		b.WriteString("\n\n## ")
		b.WriteString(entry.Name)
		b.WriteString("\n")
		b.WriteString(strings.TrimSpace(entry.Text))
	}
	return b.String()
}
