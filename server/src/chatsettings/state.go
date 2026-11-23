package chatsettings

import (
	"encoding/json"
	"sort"
	"strings"

	"chronicles-decree/server/src/action"
	"chronicles-decree/server/src/storage"
)

// StateTag is the reply-block marker the model uses to rewrite notes.
const StateTag = "state"

// DBActionTag is the reply-block marker that carries /db or /lastreply
// commands. It is stripped like <state>; the bodies run after the draft
// exists so /lastreply can address it.
const DBActionTag = "db"

// StateNotePrefix starts one note section inside a <state> block.
const StateNotePrefix = "## "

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
	// Writable lets the model rewrite this note from a <state> reply
	// block. Off by default so manual notes stay put.
	Writable bool `json:"writable,omitempty"`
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

// WritableNames lists the enabled, model-writable note names in render
// order (the names the model is allowed to rewrite).
func WritableNames(entries []StateEntry) []string {
	ordered := make([]StateEntry, 0, len(entries))
	for _, entry := range entries {
		if entry.IsEnabled() && entry.Writable {
			ordered = append(ordered, entry)
		}
	}
	if len(ordered) == 0 {
		return nil
	}
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Order != ordered[j].Order {
			return ordered[i].Order < ordered[j].Order
		}
		return ordered[i].Name < ordered[j].Name
	})
	names := make([]string, len(ordered))
	for i, entry := range ordered {
		names[i] = entry.Name
	}
	return names
}

// StateWriteInstruction renders the prompt block teaching the model the
// <state> reply format for the writable notes ("" when none).
func StateWriteInstruction(entries []StateEntry) string {
	names := WritableNames(entries)
	if len(names) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("# State updates\n")
	b.WriteString("After the scene reply, rewrite the model-writable state notes that changed. ")
	b.WriteString("Use exactly this block, and omit it when nothing changed:\n\n")
	b.WriteString("<state>\n")
	b.WriteString(StateNotePrefix)
	b.WriteString("Note name\nnew note text\n</state>\n\n")
	b.WriteString("Only these notes may be updated: ")
	b.WriteString(strings.Join(names, ", "))
	b.WriteString(".")
	return b.String()
}

// FromRecords maps storage rows to the public note shape.
func FromRecords(records []storage.ChatStateRecord) []StateEntry {
	if len(records) == 0 {
		return nil
	}
	out := make([]StateEntry, len(records))
	for i, rec := range records {
		enabled := rec.Enabled
		out[i] = StateEntry{
			Name: rec.Name, Note: rec.Note, Text: rec.Text,
			Section: rec.Section, Order: rec.Order,
			Enabled: &enabled, Writable: rec.Writable,
		}
	}
	return out
}

// ToRecord maps one note to its storage row (enabled defaults to true).
func ToRecord(entry StateEntry) storage.ChatStateRecord {
	return storage.ChatStateRecord{
		Name: entry.Name, Note: entry.Note, Text: entry.Text,
		Section: entry.SectionOr(), Order: entry.Order,
		Enabled: entry.IsEnabled(), Writable: entry.Writable,
	}
}

// ToRecords maps a note list to storage rows.
func ToRecords(entries []StateEntry) []storage.ChatStateRecord {
	out := make([]storage.ChatStateRecord, len(entries))
	for i, entry := range entries {
		out[i] = ToRecord(entry)
	}
	return out
}

// ParseStateBlock extracts <state> blocks from a model reply. Each block
// contains `## Name` sections; later blocks win for the same name. The
// returned text has every block stripped. Unknown names are returned too;
// the caller decides which notes are writable.
func ParseStateBlock(text string) (map[string]string, string) {
	bodies, stripped := action.Extract(text, StateTag)
	updates := ParseStateSections(bodies)
	return updates, strings.TrimSpace(stripped)
}

// ParseStateSections merges `## Name` sections from block bodies (in reply
// order, last one wins). It returns nil when no section was found.
func ParseStateSections(bodies []string) map[string]string {
	if len(bodies) == 0 {
		return nil
	}
	updates := map[string]string{}
	for _, body := range bodies {
		parseStateSections(body, updates)
	}
	if len(updates) == 0 {
		return nil
	}
	return updates
}

// parseStateSections reads `## Name` sections into out (last one wins).
func parseStateSections(body string, out map[string]string) {
	name := ""
	var lines []string
	flush := func() {
		if name != "" {
			out[name] = strings.TrimSpace(strings.Join(lines, "\n"))
		}
		name = ""
		lines = nil
	}
	for _, line := range strings.Split(body, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, StateNotePrefix) {
			flush()
			name = strings.TrimSpace(strings.TrimPrefix(trimmed, StateNotePrefix))
			continue
		}
		if name != "" {
			lines = append(lines, line)
		}
	}
	flush()
}
