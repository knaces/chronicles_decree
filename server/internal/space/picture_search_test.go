package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

// A command finds a picture by its tags, stores the id of the one it took, and
// the id goes back with the reply.
func TestCommandsFindPictures(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Pictures",
		Data: universe.CardData{Extensions: []universe.ExtensionDefinition{{
			UID: "demo.scene",
			Raw: json.RawMessage(`{"ext_uid":"demo.scene","namespaces":[{"name":"scene","fields":[
				{"name":"look","type":"image"},{"name":"place","type":"string"}]}],
				"commands":[{"name":"place","target":"scene"}],"init":{"scene":{"now":{"place":"inn"}}}}`),
		}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]string{}
	for _, tags := range [][]string{{"inn", "night"}, {"inn", "day"}, {"road"}} {
		asset, err := sp.Media.Add(ctx, "universe", card.ID, uniTestPNG, tags, "")
		if err != nil {
			t.Fatal(err)
		}
		ids[tags[len(tags)-1]] = asset.ShortID
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Pictures", UniverseID: card.ID})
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
	run := func(rowID, command string) commands.Result {
		t.Helper()
		result, err := sp.Commands.Execute(ctx, command, commands.RequestMeta{ChatID: created.ID, Context: commands.ContextGenerated,
			Reply: commands.ReplyContext{RowID: rowID}})
		if err != nil {
			t.Fatalf("%s: %v", command, err)
		}
		return result
	}
	look := func(want string) {
		t.Helper()
		values, err := sp.Extensions.StoreValues(ctx, created.ID)
		if err != nil {
			t.Fatal(err)
		}
		now := values["scene"].(map[string]any)["now"].(map[string]any)
		if got, _ := now["look"].(string); got != want {
			t.Errorf("look = %q, want %q", got, want)
		}
	}
	add("user", "one")
	first := add("assistant", "At the inn.")
	run(first.ID, `/place now add {"look": {{= json(picture("Inn, Night")) }}}`)
	look("inn-1")
	add("user", "two")
	second := add("assistant", "Morning.")
	run(second.ID, `/place now add {"look": {{= json(picture("inn", 1)) }}}`)
	look(ids["day"])
	run(second.ID, `/place now add {"look": {{= json(picture("cellar", "random")) }}}`)
	look(ids["day"]) // nothing fits, so nothing changes

	run(second.ID, `/expression road`)
	run(second.ID, `/expression {{= picture("cellar") }}`)
	if got, err := sp.Chat.GetRow(ctx, created.ID, second.ID); err != nil || got.Meta.Expression != ids["road"] {
		t.Errorf("the reply shows %q, %v", got.Meta.Expression, err)
	}
	background := func(row, picture string, opacity int, fit string) {
		t.Helper()
		got, err := sp.Expressions.Background(ctx, created.ID)
		if err != nil || (got == nil) != (picture == "") {
			t.Fatalf("background = %+v, %v", got, err)
		}
		if got != nil && (got.RowID != row || got.Name != picture || got.Opacity != opacity || got.Fit != fit) {
			t.Fatalf("background = %+v", got)
		}
	}
	run(first.ID, `/background Inn, Night opacity=30 fit=fit`)
	background(first.ID, "inn-1", 30, "fit")
	run(second.ID, `/background {{= picture("cellar") }}`)
	background(first.ID, "inn-1", 30, "fit")
	run(second.ID, `/background inn pick=1`)
	background(second.ID, ids["day"], 0, "")
	run(second.ID, `/background none`)
	background("", "", 0, "")
	speakers, err := sp.Expressions.Speakers(ctx, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	chosen, err := sp.Expressions.Chosen(ctx, created.ID, speakers)
	if err != nil || len(chosen) != 1 || chosen[0].Name != "road-1" || chosen[0].EntityID != card.ID {
		t.Errorf("chosen = %+v, %v", chosen, err)
	}

	if err := sp.Chat.ReadTx(ctx, created.ID, func(tx storage.Tx) error {
		defs, err := ActiveExtensionDefinitionsTx(ctx, tx, sp.Universes, sp.Extensions)
		if err != nil {
			return err
		}
		records, err := sp.Extensions.ListRecords(ctx, tx)
		if err != nil {
			return err
		}
		galleries, err := PictureGalleriesTx(ctx, tx, sp.Universes, sp.Party, sp.Media)
		if err != nil {
			return err
		}
		found, err := extensions.Pictures(defs, records, galleries)
		if err != nil || len(found) != 1 || found[0].Name != "inn-2" || found[0].MediaID == "" {
			t.Errorf("pictures = %+v, %v", found, err)
		}
		snap, err := sp.Extensions.ReadSnapshot(ctx, tx, defs)
		if err != nil || len(snap.Records) != 1 || snap.Records[0].ValueJSON != `{"place":"inn"}` {
			t.Errorf("a model gets %+v, %v", snap.Records, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	second, err = sp.Chat.GetRow(ctx, created.ID, second.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := sp.Chat.DeleteRow(ctx, created.ID, second.ID, second.Revision); err != nil {
		t.Fatal(err)
	}
	look(ids["night"])
	background(first.ID, "inn-1", 30, "fit") // back with the deleted turn
}
