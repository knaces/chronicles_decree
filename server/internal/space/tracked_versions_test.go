package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/universe"
)

// Values written by replies go back, newest first, when the replies are deleted
// or left out of a branch, and follow an edit; values changed by hand stay.
func TestReplyStoredValuesFollowRows(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Tracked World",
		Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
			UID: "demo.stats",
			Raw: json.RawMessage(`{"ext_uid":"demo.stats","name":"Demo",
				"namespaces":[{"name":"stats"}],"init":{"stats":{"hero":{"hp":100}}}}`),
		}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Tracked", UniverseID: card.ID})
	if err != nil {
		t.Fatal(err)
	}
	add := func(role, text string) chat.Row {
		t.Helper()
		row, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: role, Text: text})
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	store := func(replyRow, command string) {
		t.Helper()
		meta := commands.RequestMeta{ChatID: created.ID, Context: commands.ContextGenerated,
			Reply: commands.ReplyContext{RowID: replyRow}}
		if replyRow == "" {
			meta.Context = commands.ContextComposer
		}
		if _, err := sp.Commands.Execute(ctx, "/store demo.stats stats "+command, meta); err != nil {
			t.Fatal(err)
		}
	}
	want := func(step, chatID, hero, pet string) {
		t.Helper()
		values, err := sp.Extensions.StoreValues(ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(values["stats"])
		got := `{"hero":` + hero + pet + `}`
		if string(raw) != got {
			t.Errorf("%s: stored %s, want %s", step, raw, got)
		}
	}

	add("user", "one")
	first := add("assistant", "first reply")
	store(first.ID, `hero set {"hp":90}`)
	second := add("user", "two")
	reply := add("assistant", "second reply")
	store(reply.ID, `hero set {"hp":80}`)
	store(reply.ID, `hero set {"hp":70}`)
	store(reply.ID, `pet set {"hp":5}`)
	want("written", created.ID, `{"hp":70}`, `,"pet":{"hp":5}`)

	branch, err := sp.Chat.Branch(ctx, created.ID, first.ID, "branch")
	if err != nil {
		t.Fatal(err)
	}
	want("branch", branch.ID, `{"hp":90}`, "")
	want("source after branch", created.ID, `{"hp":70}`, `,"pet":{"hp":5}`)

	if _, err := sp.Chat.EditRow(ctx, created.ID, reply.ID, reply.Revision, "second reply, edited"); err != nil {
		t.Fatal(err)
	}
	want("edited", created.ID, `{"hp":70}`, `,"pet":{"hp":5}`)

	if err := sp.Chat.DeleteRow(ctx, created.ID, second.ID, second.Revision); err != nil {
		t.Fatal(err)
	}
	want("turn deleted", created.ID, `{"hp":90}`, "")

	store("", `hero set {"hp":33}`)
	rows, err := sp.Chat.AllRows(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := sp.Chat.DeleteRow(ctx, created.ID, rows[0].ID, rows[0].Revision); err != nil {
		t.Fatal(err)
	}
	want("hand value stays", created.ID, `{"hp":33}`, "")
}
