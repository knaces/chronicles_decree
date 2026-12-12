package chat_test

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"chronicles-decree/server/src/api"
	"chronicles-decree/server/src/character"
	"chronicles-decree/server/src/chat"
	"chronicles-decree/server/src/storage"
	"chronicles-decree/server/src/user"
)

var updateGolden = flag.Bool("update", false, "rewrite prompt golden files")

// checkGolden compares one builder's exact provider message array (role +
// content + order + count) against testdata/<name>.golden. Run
// `go test ./src/chat -run TestPromptGolden -update` only when a prompt
// change is intended, and review the resulting diff by hand.
func checkGolden(t *testing.T, name string, msgs []api.Message) {
	t.Helper()
	var b strings.Builder
	for i, m := range msgs {
		fmt.Fprintf(&b, "--- %d %s ---\n%s\n", i, m.Role, m.Content)
	}
	checkGoldenText(t, name, b.String())
}

// checkGoldenText is the shared golden file assertion; callers own the text
// shape (one message array or a multi-call trace).
func checkGoldenText(t *testing.T, name, body string) {
	t.Helper()
	path := filepath.Join("testdata", name+".golden")
	if *updateGolden {
		if err := os.MkdirAll("testdata", 0o755); err != nil {
			t.Fatalf("mkdir testdata: %v", err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatalf("write golden: %v", err)
		}
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read golden %s (run with -update to create): %v", path, err)
	}
	if want := string(raw); want != body {
		t.Fatalf("prompt output for %s changed\n--- want ---\n%s\n--- got ---\n%s", name, want, body)
	}
}

// addPartyMembers creates one NPC per name and returns their party ids.
func addPartyMembers(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64, names ...string) []int64 {
	return addPartyMembersWithUsers(t, m, store, chatID, nil, names...)
}

// addPartyMembersWithUsers wires optional profile deps (regex/name) before
// adding members, so prompt-transform tests see the profile config.
func addPartyMembersWithUsers(t *testing.T, m *chat.Manager, store *storage.Manager, chatID int64, users *user.Manager, names ...string) []int64 {
	t.Helper()
	ctx := context.Background()
	chars := character.New(store)
	m.SetCharacterDeps(chars, users)
	ids := make([]int64, 0, len(names))
	for _, name := range names {
		ch, err := chars.Create(ctx, character.Character{
			Name:        name,
			Description: character.Entry{Content: name + " sheet."},
		})
		if err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		row, err := m.AddPartyMember(ctx, chatID, ch.ID, "")
		if err != nil {
			t.Fatalf("add %s: %v", name, err)
		}
		ids = append(ids, row.ID)
	}
	return ids
}

// storageManager keeps the fixture signature readable.
// TestPromptGoldenScene pins the normal universe reply payload.
func TestPromptGoldenScene(t *testing.T) {
	m, fs, _, chatID := newReplyStack(t)
	ctx := context.Background()
	tr := &queueTransport{replies: []string{"Main reply."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) == 0 {
		t.Fatal("no transport call")
	}
	checkGolden(t, "scene", tr.calls[0])
}

// TestPromptGoldenPartyIndividual pins one per-member reaction prompt.
func TestPromptGoldenPartyIndividual(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse: strPtr(chat.PartyResponseIndividual),
		PartyGeneration: &chat.PartyGenerationPatch{
			Single:                strPtr("SINGLE PRE for {{party}} by {{user}}"),
			PostInstruct:          strPtr("SINGLE POST for {{party}}"),
			PostInstructPiggyback: strPtr("SINGLE POST for {{party}}"),
		},
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	tr := &queueTransport{replies: []string{"Main reply.", "Mira reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + party", len(tr.calls))
	}
	checkGolden(t, "party_individual", tr.calls[1])
}

// TestPromptGoldenPartyGrouped pins one consolidated grouped reaction prompt.
func TestPromptGoldenPartyGrouped(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseUser),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{replies: []string{"Main reply.", grouped}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 2 {
		t.Fatalf("calls = %d, want main + grouped party", len(tr.calls))
	}
	checkGolden(t, "party_grouped", tr.calls[1])
}

// TestPromptGoldenUniverseReaction pins the default universe response to a
// consolidated party group.
func TestPromptGoldenUniverseReaction(t *testing.T) {
	m, fs, store, chatID := newReplyStack(t)
	ctx := context.Background()
	addPartyMembers(t, m, store, chatID, "Mira", "Jax")
	if _, err := m.UpdateSettings(ctx, chatID, chat.SettingsPatch{Party: &chat.PartySettingsPatch{
		PartyResponse:    strPtr(chat.PartyResponseGrouped),
		UniverseResponse: strPtr(chat.UniverseResponseGrouped),
	}}); err != nil {
		t.Fatalf("settings: %v", err)
	}
	grouped := "<turn character=\"Mira\">Mira line.</turn>\n<turn character=\"Jax\">Jax line.</turn>"
	tr := &queueTransport{replies: []string{"Main reply.", grouped, "Universe reacts."}}
	m.SetReplyDeps(tr, fakeSecrets{})
	fs.payload = partyPayload()

	if err := m.Reply(ctx, chatID, "go", func(chat.ReplyEvent) error { return nil }); err != nil {
		t.Fatalf("Reply: %v", err)
	}
	if len(tr.calls) < 3 {
		t.Fatalf("calls = %d, want main + party + universe", len(tr.calls))
	}
	checkGolden(t, "universe_reaction", tr.calls[2])
}

// TestPromptGoldenPreviewWithDraft pins the debug preview: the draft prompt
// must produce the same transformed message list the real request would.
func TestPromptGoldenPreviewWithDraft(t *testing.T) {
	m, fs, _, chatID := newReplyStack(t)
	ctx := context.Background()
	fs.payload = partyPayload()

	preview, err := m.PreviewPayload(ctx, chatID, "draft {{user}} text")
	if err != nil {
		t.Fatalf("PreviewPayload: %v", err)
	}
	checkGolden(t, "preview_draft", preview.Messages)
}
