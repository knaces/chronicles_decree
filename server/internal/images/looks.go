package images

import (
	"context"
	"strings"

	"chronicles-decree/server/internal/lore"
	"chronicles-decree/server/internal/macros"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/universe"
)

// writerLooksIntro heads the characters given to the model that writes a
// picture prompt.
const writerLooksIntro = "How these characters look. Describe the ones who are in the picture this way, and change only what the story has changed:"

// CharacterLook is what a character puts into picture prompts. A character
// without text is kept, because its name still tells others apart.
type CharacterLook struct {
	Name string
	Text string
	// OnStage marks the user's character and present party members: a story
	// often shows them without a name.
	OnStage bool
	// Avatars are the galleries that may hold this character's avatar, the
	// first with a picture counts.
	Avatars []AvatarOwner
}

// SheetLook is the picture text of one sheet.
func SheetLook(name string, sheet scroll.CharacterSheet) CharacterLook {
	var parts []string
	for _, text := range sheet.ScopedTexts(scroll.SheetInPicture) {
		parts = append(parts, strings.Fields(macros.ExpandSelf(text.Text, name))...)
	}
	return CharacterLook{Name: name, Text: strings.Join(parts, " ")}
}

// chatLooks lists the characters a chat knows: the user's, the party, then
// characters of the universe that are not in the party.
func chatLooks(snap scroll.Snapshot) []CharacterLook {
	var out []CharacterLook
	seen := map[string]int{}
	add := func(look CharacterLook, avatar AvatarOwner) {
		key := strings.ToLower(look.Name)
		if key == "" {
			return
		}
		at, known := seen[key]
		if !known {
			at = len(out)
			seen[key] = at
			out = append(out, look)
		}
		if avatar.ID != "" {
			out[at].Avatars = append(out[at].Avatars, avatar)
		}
	}
	names, _ := imageRosterNames(snap.Party)
	for i, member := range snap.Party.Members {
		look := SheetLook(names[i], snap.Characters[member.CharacterID])
		look.OnStage = member.IsUser || member.Present
		add(look, AvatarOwner{"character", member.CharacterID})
	}
	if snap.Card != nil {
		for _, sheet := range snap.Card.Cast {
			add(SheetLook(sheet.Name, sheet), AvatarOwner{"universe", universe.CharacterMediaID(snap.Card.ID, sheet.ID)})
		}
	}
	return out
}

// looksFor picks the characters with a look that text names, and with onStage
// also those who are there anyway.
func looksFor(looks []CharacterLook, text string, onStage bool) []CharacterLook {
	names := make([]string, len(looks))
	for i, look := range looks {
		names[i] = look.Name
	}
	named := lore.NamesIn(text, names)
	var out []CharacterLook
	for i, look := range looks {
		if look.Text != "" && (named[i] || (onStage && look.OnStage)) {
			out = append(out, look)
		}
	}
	return out
}

func lookLines(looks []CharacterLook) string {
	lines := make([]string, len(looks))
	for i, look := range looks {
		lines[i] = look.Name + ": " + look.Text
	}
	return strings.Join(lines, "\n")
}

// writerLooks is the block for the model that writes the picture prompt from
// the story rows it reads.
func writerLooks(snap scroll.Snapshot) string {
	var story strings.Builder
	for _, row := range snap.Rows {
		story.WriteString(row.Text)
		story.WriteString("\n")
	}
	looks := looksFor(chatLooks(snap), story.String(), true)
	if len(looks) == 0 {
		return ""
	}
	return writerLooksIntro + "\n" + lookLines(looks)
}

// withLooks adds looks to a prompt nobody rewrites, one line for each
// character. A look the prompt already holds is not repeated.
func withLooks(prompt string, looks []CharacterLook) string {
	var missing []CharacterLook
	for _, look := range looks {
		if look.Text != "" && !strings.Contains(prompt, look.Text) {
			missing = append(missing, look)
		}
	}
	if len(missing) == 0 {
		return prompt
	}
	return prompt + "\n" + lookLines(missing)
}

// addChatLooks completes a written chat picture prompt, from the user or an
// <image> tag, with the looks of the characters it names.
func (m *Manager) addChatLooks(ctx context.Context, chatID, prompt string) (string, error) {
	if m.deps.PromptSource == nil {
		return prompt, nil
	}
	snap, err := m.deps.PromptSource.Snapshot(ctx, chatID)
	if err != nil {
		return "", err
	}
	looks := looksFor(chatLooks(snap), prompt, false)
	rules := imageRenderRules(snap)
	for i := range looks {
		looks[i].Text = macros.Expand(looks[i].Text, macros.Context{
			User: rules.User, Universe: rules.Universe, Roster: rules.Roster, HasUser: rules.HasUser,
		})
	}
	return withLooks(prompt, looks), nil
}
