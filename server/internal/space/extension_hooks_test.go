package space_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/storage"
	"chronicles-decree/server/internal/universe"
)

func TestSpaceExtensionHooksInitAndBranchClone(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })
	sp, release, err := m.BeginUse(ctx, "acct-ext")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	t.Cleanup(release)
	if sp.Extensions == nil {
		t.Fatal("space did not expose extension manager")
	}

	// Universe validation hook (extensions.ValidateDefinitions) owns envelope,
	// ext_uid presence/uniqueness, and cap validation for card writes.
	for _, tc := range []struct {
		name string
		exts []universe.ExtensionDefinition
	}{
		{"unknown field", []universe.ExtensionDefinition{{
			UID: "bad", Raw: json.RawMessage(`{"ext_uid":"bad","unknown":true}`),
		}}},
		{"missing ext_uid", []universe.ExtensionDefinition{{
			Raw: json.RawMessage(`{"name":"no uid"}`),
		}}},
		{"duplicate ext_uid", []universe.ExtensionDefinition{
			{UID: "dup", Raw: json.RawMessage(`{"ext_uid":"dup"}`)},
			{UID: "dup", Raw: json.RawMessage(`{"ext_uid":"dup"}`)},
		}},
	} {
		_, err = sp.Universes.Create(ctx, universe.CardInput{
			Name: "Bad Ext Card " + tc.name,
			Data: universe.CardData{Extensions: tc.exts},
		})
		if !apperr.Is(err, apperr.CodeValidation) {
			t.Fatalf("%s card extension create = %v; want validation", tc.name, err)
		}
	}

	card, err := sp.Universes.Create(ctx, universe.CardInput{
		Name: "Ext Space World",
		Data: universe.CardData{
			Scenarios: []universe.Scenario{{Name: "start", Greetings: []string{"Hello ext"}}},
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
		Name: "Ext Space Chat", UniverseID: card.ID, Scenario: "start",
	})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	readRecords := func(chatID string) []extensions.Record {
		t.Helper()
		var records []extensions.Record
		if err := sp.Chat.ReadTx(ctx, chatID, func(tx storage.Tx) error {
			var err error
			records, err = sp.Extensions.ListRecords(ctx, tx)
			return err
		}); err != nil {
			t.Fatalf("ReadTx(%q): %v", chatID, err)
		}
		return records
	}
	records := readRecords(created.ID)
	if len(records) != 1 || records[0].Entry != "hero" || records[0].Revision != 1 ||
		records[0].ValueJSON != `{"hp":10}` {
		t.Fatalf("init extension records = %+v", records)
	}

	// The space wires /store executor hooks against chat transactions and the
	// active card definitions; the registry parses once and passes the parsed
	// StoreCommand to the executor.
	inv := commands.Invocation{Meta: commands.RequestMeta{ChatID: created.ID}}
	getCmd, err := commands.ParseStoreCommand("demo.stats stats hero get")
	if err != nil {
		t.Fatalf("parse get: %v", err)
	}
	res, err := sp.Extensions.ExecuteStore(ctx, getCmd, inv)
	if err != nil || res.Kind != commands.ResultToast || res.Data["revision"] != int64(1) {
		t.Fatalf("ExecuteStore get = %+v, %v", res, err)
	}
	setCmd, err := commands.ParseStoreCommand(`demo.stats stats hero set --rev 1 {"hp":12}`)
	if err != nil {
		t.Fatalf("parse set: %v", err)
	}
	res, err = sp.Extensions.ExecuteStore(ctx, setCmd, inv)
	if err != nil || res.Data["revision"] != int64(2) {
		t.Fatalf("ExecuteStore set = %+v, %v", res, err)
	}

	// Add an extra record and branch; the destination copies extension records.
	defs := sp.Extensions.ValidDefinitions(card.Data.ExtensionRaws())
	if err := sp.Chat.WriteTx(ctx, created.ID, func(tx storage.Tx) error {
		_, err := sp.Extensions.Set(ctx, tx, defs, "demo.stats", "stats", "sidekick",
			json.RawMessage(`{"hp":5}`), 0)
		return err
	}); err != nil {
		t.Fatalf("extension Set: %v", err)
	}
	st, err := sp.Chat.State(ctx, created.ID, 0)
	if err != nil || len(st.Rows) == 0 {
		t.Fatalf("chat state = %+v, %v", st, err)
	}
	branch, err := sp.Chat.Branch(ctx, created.ID, st.Rows[0].ID, "Ext Space Branch")
	if err != nil {
		t.Fatalf("Chat.Branch: %v", err)
	}
	srcRecords := readRecords(created.ID)
	dstRecords := readRecords(branch.ID)
	if len(srcRecords) != 2 || len(dstRecords) != 2 ||
		srcRecords[0] != dstRecords[0] || srcRecords[1] != dstRecords[1] {
		t.Fatalf("branch clone records src=%+v dst=%+v", srcRecords, dstRecords)
	}
}
