package chat_test

import (
	"context"
	"strings"
	"testing"

	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
)

// TestGroupedPartyHidesTurnTags pins the grouped party display contract:
// `<turn>` wrappers are parsed on completion, never streamed.
func TestGroupedPartyHidesTurnTags(t *testing.T) {
	t.Parallel()
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()

	chars := character.New(store)
	mira, err := chars.Create(ctx, character.Character{Name: "Mira", Description: character.Entry{Content: "Scout."}})
	if err != nil {
		t.Fatalf("char Mira: %v", err)
	}
	jax, err := chars.Create(ctx, character.Character{Name: "Jax", Description: character.Entry{Content: "Pilot."}})
	if err != nil {
		t.Fatalf("char Jax: %v", err)
	}
	m.SetCharacterDeps(chars, nil)
	if _, err := m.AddPartyMember(ctx, chatID, mira.ID, ""); err != nil {
		t.Fatalf("add Mira: %v", err)
	}
	if _, err := m.AddPartyMember(ctx, chatID, jax.ID, ""); err != nil {
		t.Fatalf("add Jax: %v", err)
	}
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	fs.payload = partyPayload()

	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{replies: []string{"Main reply.", grouped}}
	m.SetReplyDeps(tr, fakeSecrets{})

	var partyStream strings.Builder
	if err := m.Reply(ctx, chatID, "go", func(ev chat.ReplyEvent) error {
		if ev.Kind == chat.ReplyEventPartyDelta {
			partyStream.WriteString(ev.Text)
		}
		return nil
	}); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	got := partyStream.String()
	if strings.Contains(got, "<turn") || strings.Contains(got, "</turn>") {
		t.Fatalf("grouped party stream leaked turn tags: %q", got)
	}
	if !strings.Contains(got, "Mira line.") || !strings.Contains(got, "Jax line.") {
		t.Fatalf("grouped party stream lost bodies: %q", got)
	}
}
