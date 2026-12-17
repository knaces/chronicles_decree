package space

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

func TestInternalSpaceCommandsSummaryStoreAndOwnerActions(t *testing.T) {
	ctx := context.Background()
	sp, _, _, _ := newInternalSpace(t)
	seedInternalImageConnection(t, sp)
	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Commands World",
		Data: universe.CardData{
			Extensions: []universe.ExtensionDefinition{{
				UID: "demo.stats",
				Raw: json.RawMessage(`{
					"ext_uid":"demo.stats","name":"Demo",
					"namespaces":[{"name":"stats"}],
					"init":{"stats":{"hero":{"hp":10}}}
				}`),
			}},
		},
	})
	if err != nil {
		t.Fatalf("Universes.Create: %v", err)
	}
	created, err := sp.Chat.Create(ctx, chat.CreateInput{
		Name: "Commands Chat", UniverseID: card.ID,
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	row, err := sp.Chat.AppendRow(ctx, created.ID, chat.RowInput{Role: "user", Text: "hello"})
	if err != nil {
		t.Fatalf("AppendRow: %v", err)
	}
	meta := commands.RequestMeta{ChatID: created.ID, Context: commands.ContextComposer}

	// /summary <rowID> <text> updates the committed row summary.
	res, err := sp.Commands.Execute(ctx, "/summary "+row.ID+" important summary text", meta)
	if err != nil {
		t.Fatalf("/summary: %v", err)
	}
	if res.Kind != commands.ResultSummaryWrite || res.Data["row_id"] != row.ID {
		t.Fatalf("/summary result = %+v", res)
	}
	state, err := sp.Chat.State(ctx, created.ID, 0)
	if err != nil {
		t.Fatalf("Chat.State: %v", err)
	}
	updated := false
	for _, r := range state.Rows {
		if r.ID == row.ID {
			updated = r.Summary == "important summary text"
		}
	}
	if !updated {
		t.Fatalf("committed row summary not updated: %+v", state.Rows)
	}

	// /store get/set/delete through the per-space command registry and space hooks.
	res, err = sp.Commands.Execute(ctx, "/store demo.stats stats hero get", meta)
	if err != nil {
		t.Fatalf("/store get: %v", err)
	}
	if res.Kind != commands.ResultToast || res.Data["revision"] != int64(1) {
		t.Fatalf("/store get result = %+v", res)
	}
	res, err = sp.Commands.Execute(ctx, `/store demo.stats stats hero set --rev 1 {"hp":12}`, meta)
	if err != nil || res.Data["revision"] != int64(2) {
		t.Fatalf("/store set = %+v, %v", res, err)
	}
	var records []extensions.Record
	if err := sp.Chat.ReadTx(ctx, created.ID, func(tx storage.Tx) error {
		var lerr error
		records, lerr = sp.Extensions.ListRecords(ctx, tx)
		return lerr
	}); err != nil {
		t.Fatalf("ListRecords: %v", err)
	}
	if len(records) != 1 || records[0].Entry != "hero" || records[0].Revision != 2 ||
		records[0].ValueJSON != `{"hp":12}` {
		t.Fatalf("persisted extension records = %+v", records)
	}
	res, err = sp.Commands.Execute(ctx, "/store demo.stats stats hero delete --rev 2", meta)
	if err != nil || res.Kind != commands.ResultToast {
		t.Fatalf("/store delete = %+v, %v", res, err)
	}
	if _, err := sp.Commands.Execute(ctx, "/store demo.stats stats hero get", meta); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("/store get after delete err = %v, want not_found", err)
	}

	// Owner action commands route through the space generation action queue.
	res, err = sp.Commands.Execute(ctx, "/image scene", meta)
	if err != nil {
		t.Fatalf("/image: %v", err)
	}
	if res.Kind != commands.ResultJobStart || res.Data["type"] != "image" {
		t.Fatalf("/image result = %+v", res)
	}
	res, err = sp.Commands.Execute(ctx, "/party", meta)
	if err != nil {
		t.Fatalf("/party: %v", err)
	}
	if res.Kind != commands.ResultJobStart || res.Data["type"] != "party" {
		t.Fatalf("/party result = %+v", res)
	}
	// /db routes through the chat data executor; unsupported scope is validation.
	if _, err := sp.Commands.Execute(ctx, "/db app foo entry value", meta); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("/db unsupported scope err = %v, want validation", err)
	}
	if _, err := sp.Commands.Execute(ctx, "/db chat unsupported entry value", meta); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("/db unsupported target err = %v, want validation", err)
	}
}
