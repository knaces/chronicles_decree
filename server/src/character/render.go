// Party rendering: one consolidated static block describing the active
// non-user party members.
package character

import (
	"strings"

	"chronicles-decree/server/src/identity"
	"chronicles-decree/server/src/macros"
)

// Participant is a party member joined with its character sheet.
type Participant struct {
	Character Character
}

// RenderParty renders the consolidated "# Party" block. Empty when no
// participant has prompt-bearing text.
func RenderParty(participants []Participant) string {
	var parts []string
	for _, p := range participants {
		if !p.Character.PromptText() {
			continue
		}
		var b strings.Builder
		name := identity.DisplayName(p.Character.Name)
		b.WriteString("## ")
		b.WriteString(name)
		b.WriteString("\n")
		writeField(&b, "", macros.ExpandSelf(p.Character.Description.Content, name))
		parts = append(parts, strings.TrimRight(b.String(), "\n"))
	}
	if len(parts) == 0 {
		return ""
	}
	return "# Party\n\n" + strings.Join(parts, "\n\n")
}

// RenderPartyNames renders the lightweight "# Party" cast list used by
// the normal Scroll payload. Descriptions/notes are inserted through the
// character lorebook entries instead.
func RenderPartyNames(participants []Participant) string {
	var names []string
	for _, p := range participants {
		name := strings.TrimSpace(identity.DisplayName(p.Character.Name))
		if name != "" {
			names = append(names, "- "+name)
		}
	}
	if len(names) == 0 {
		return ""
	}
	return "# Party\n\n" + strings.Join(names, "\n")
}

func writeField(b *strings.Builder, label, value string) {
	value = strings.TrimSpace(value)
	if value == "" {
		return
	}
	b.WriteString("\n")
	b.WriteString(label)
	b.WriteString(value)
	b.WriteString("\n")
}
