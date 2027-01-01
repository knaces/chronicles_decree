package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// Values written by replies go back, newest first, when the replies are deleted
// or left out of a branch, and follow an edit. The user's own changes belong to
// the message that was the newest and go with it.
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
		values, err := sp.Extensions.StoreValues(ctx, chatID, "")
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := json.Marshal(values["stats"])
		got := `{"hero":` + hero + pet + `}`
		if string(raw) != got {
			t.Errorf("%s: stored %s, want %s", step, raw, got)
		}
	}

	one := add("user", "one")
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

	if _, err := sp.Chat.MoveRow(ctx, created.ID, first.ID, reply.ID, ""); err != nil {
		t.Fatal(err)
	}
	want("older reply moved to the end", created.ID, `{"hp":90}`, "")
	if _, err := sp.Chat.MoveRow(ctx, created.ID, first.ID, one.ID, second.ID); err != nil {
		t.Fatal(err)
	}
	want("moved back", created.ID, `{"hp":70}`, `,"pet":{"hp":5}`)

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
	want("the first turn takes the hand value along", created.ID, `{"hp":100}`, "")
	store("", `hero set {"hp":33}`) // no message left: a starting value

	// Taking the chat back over several turns undoes all their writes.
	kept := add("user", "three")
	store("", `hero set {"hp":60}`)
	from := add("assistant", "third reply")
	store(from.ID, `hero set {"hp":50}`)
	add("user", "four")
	last := add("assistant", "fourth reply")
	store(last.ID, `hero set {"hp":40}`)
	store(last.ID, `pet set {"hp":1}`)
	if err := sp.Chat.DeleteRange(ctx, created.ID, from.ID, last.ID); err != nil {
		t.Fatal(err)
	}
	want("taken back to the user's message and its change", created.ID, `{"hp":60}`, "")
	if rows, err = sp.Chat.AllRows(ctx, created.ID); err != nil || rows[len(rows)-1].ID != kept.ID {
		t.Fatalf("rows after going back = %+v, %v", rows, err)
	}
	if err := sp.Chat.DeleteRow(ctx, created.ID, rows[len(rows)-1].ID, rows[len(rows)-1].Revision); err != nil {
		t.Fatal(err)
	}
	want("starting value stays", created.ID, `{"hp":33}`, "")
}

// Two replies write one shared entry. Taking the older reply's write away, or
// choosing it again, shows once the later write is gone.
func TestSharedEntryUndoUnderLaterReply(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Bag World",
		Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
			UID: "demo.bag",
			Raw: json.RawMessage(`{"ext_uid":"demo.bag","namespaces":[{"name":"bag"}],"init":{"bag":{"all":["torch"]}}}`),
		}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	const (
		start = `["torch"]`
		rope  = `["torch","rope"]`
		both  = `["torch","rope","coin"]`
	)
	type world struct {
		id            string
		first, second chat.Row
	}
	set := func(id, row, value string) {
		t.Helper()
		meta := commands.RequestMeta{ChatID: id, Context: commands.ContextGenerated,
			Reply: commands.ReplyContext{RowID: row}}
		if row == "" {
			meta.Context = commands.ContextComposer
		}
		if _, err := sp.Commands.Execute(ctx, "/store demo.bag bag all set "+value, meta); err != nil {
			t.Fatal(err)
		}
	}
	setup := func(t *testing.T, firstVariants, secondVariants []string, between string) world {
		t.Helper()
		c, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Bag", UniverseID: card.ID})
		if err != nil {
			t.Fatal(err)
		}
		add := func(role, text string, variants []string) chat.Row {
			t.Helper()
			row, err := sp.Chat.AppendRow(ctx, c.ID, chat.RowInput{Role: role, Text: text})
			if err != nil {
				t.Fatal(err)
			}
			if variants == nil {
				return row
			}
			raw, _ := json.Marshal(variants)
			if err := sp.Chat.WriteTx(ctx, c.ID, func(tx storage.Tx) error {
				_, err := tx.Exec(ctx, "UPDATE chat_row SET variants_json = ? WHERE id = ?", string(raw), row.ID)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			return row
		}
		w := world{id: c.ID}
		add("user", "one", nil)
		w.first = add("assistant", "first", firstVariants)
		set(c.ID, w.first.ID, rope)
		if between != "" {
			set(c.ID, "", between)
		}
		// Only replies of the last turn can switch versions.
		if firstVariants == nil {
			add("user", "two", nil)
		}
		w.second = add("assistant", "second", secondVariants)
		return w
	}
	fresh := func(t *testing.T, id, row string) chat.Row {
		t.Helper()
		rows, err := sp.Chat.AllRows(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			if r.ID == row {
				return r
			}
		}
		t.Fatalf("row %s is gone", row)
		return chat.Row{}
	}
	del := func(t *testing.T, id, row string) {
		t.Helper()
		if err := sp.Chat.DeleteRow(ctx, id, row, fresh(t, id, row).Revision); err != nil {
			t.Fatal(err)
		}
	}
	pick := func(t *testing.T, id, row string, index int) {
		t.Helper()
		if _, err := sp.Chat.SelectVariant(ctx, id, row, fresh(t, id, row).Revision, index); err != nil {
			t.Fatal(err)
		}
	}
	want := func(t *testing.T, step, id, value string) {
		t.Helper()
		values, err := sp.Extensions.StoreValues(ctx, id, "")
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := json.Marshal(values["bag"]); string(got) != `{"all":`+value+`}` {
			t.Errorf("%s: %s, want %s", step, got, value)
		}
	}

	t.Run("older then later deleted", func(t *testing.T) {
		w := setup(t, nil, nil, "")
		set(w.id, w.second.ID, both)
		del(t, w.id, w.first.ID)
		want(t, "older deleted", w.id, both)
		del(t, w.id, w.second.ID)
		want(t, "both deleted", w.id, start)
	})
	t.Run("older version chosen again", func(t *testing.T) {
		w := setup(t, []string{"first", "other"}, nil, "")
		set(w.id, w.second.ID, both)
		pick(t, w.id, w.first.ID, 1)
		want(t, "other version", w.id, both)
		pick(t, w.id, w.first.ID, 0)
		del(t, w.id, w.second.ID)
		want(t, "chosen again, later deleted", w.id, rope)
		pick(t, w.id, w.first.ID, 1)
		want(t, "other version alone", w.id, start)
	})
	t.Run("later reply keeps its versions", func(t *testing.T) {
		w := setup(t, nil, []string{"second", "other"}, "")
		set(w.id, w.second.ID, both)
		pick(t, w.id, w.second.ID, 1)
		set(w.id, w.second.ID, `["torch","rope","gem"]`)
		del(t, w.id, w.first.ID)
		pick(t, w.id, w.second.ID, 0)
		want(t, "first version again", w.id, both)
		pick(t, w.id, w.second.ID, 1)
		want(t, "second version again", w.id, `["torch","rope","gem"]`)
		del(t, w.id, w.second.ID)
		want(t, "both deleted", w.id, start)
	})
	t.Run("later reply returned to the same value", func(t *testing.T) {
		w := setup(t, nil, nil, "")
		set(w.id, w.second.ID, both)
		set(w.id, w.second.ID, rope)
		del(t, w.id, w.first.ID)
		want(t, "later value stays", w.id, rope)
		del(t, w.id, w.second.ID)
		want(t, "both deleted", w.id, start)
	})
	t.Run("value set by hand goes with its reply", func(t *testing.T) {
		w := setup(t, nil, nil, `["hand"]`)
		set(w.id, w.second.ID, both)
		del(t, w.id, w.second.ID)
		want(t, "later deleted", w.id, `["hand"]`)
		w = setup(t, nil, nil, `["hand"]`)
		set(w.id, w.second.ID, both)
		del(t, w.id, w.first.ID)
		want(t, "older deleted", w.id, both)
		del(t, w.id, w.second.ID)
		want(t, "both deleted", w.id, start)
	})
	t.Run("value set by hand stays with the version it was set on", func(t *testing.T) {
		w := setup(t, nil, []string{"second", "other"}, "")
		set(w.id, w.second.ID, both)
		set(w.id, "", `["hand"]`)
		pick(t, w.id, w.second.ID, 1)
		want(t, "other version", w.id, rope)
		pick(t, w.id, w.second.ID, 0)
		want(t, "first version again", w.id, `["hand"]`)
	})
	t.Run("value set by hand after an earlier reply of the turn", func(t *testing.T) {
		w := setup(t, []string{"first", "other"}, nil, "")
		set(w.id, w.second.ID, both)
		set(w.id, "", `["hand"]`)
		pick(t, w.id, w.first.ID, 1)
		want(t, "earlier reply swiped", w.id, `["hand"]`)
		del(t, w.id, w.second.ID)
		want(t, "later reply deleted", w.id, start)
	})
	t.Run("a change is counted once per version", func(t *testing.T) {
		w := setup(t, nil, []string{"second", "other"}, "")
		add := func(row, value string) {
			t.Helper()
			meta := commands.RequestMeta{ChatID: w.id, Context: commands.ContextGenerated,
				Reply: commands.ReplyContext{RowID: row}}
			if _, err := sp.Commands.Execute(ctx, "/store demo.bag bag all add "+value, meta); err != nil {
				t.Fatal(err)
			}
		}
		add(w.second.ID, `["+ torch", "- rope"]`)
		pick(t, w.id, w.second.ID, 1)
		want(t, "other version starts from the message before", w.id, rope)
		add(w.second.ID, `["+ torch"]`)
		for range 3 {
			pick(t, w.id, w.second.ID, 0)
			want(t, "first version", w.id, `["torch x2"]`)
			pick(t, w.id, w.second.ID, 1)
			want(t, "other version", w.id, `["torch x2","rope"]`)
		}
		del(t, w.id, w.second.ID)
		want(t, "deleted", w.id, rope)
	})
	t.Run("value set by hand on the opener is a starting value", func(t *testing.T) {
		c, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Bag", UniverseID: card.ID})
		if err != nil {
			t.Fatal(err)
		}
		greeting, err := sp.Chat.AppendRow(ctx, c.ID, chat.RowInput{Role: "assistant", Origin: "greeting", Text: "Hello."})
		if err != nil {
			t.Fatal(err)
		}
		set(c.ID, "", `["hand"]`)
		if _, err := sp.Chat.EditRow(ctx, c.ID, greeting.ID, greeting.Revision, "Welcome."); err != nil {
			t.Fatal(err)
		}
		want(t, "other opener", c.ID, `["hand"]`)
		del(t, c.ID, greeting.ID)
		want(t, "opener deleted", c.ID, `["hand"]`)
	})
}
