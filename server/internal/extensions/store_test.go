package extensions_test

import (
	"context"
	"encoding/json"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/storage"
)

func TestStoreExecutorAndCommandSeam(t *testing.T) {
	ctx := context.Background()
	db := openChatDB(t)
	clock, _ := newTestClock()
	mgr := extensions.NewManager(clock)
	defs := parseDefs(t, statsDefinition)
	mgr.SetStoreHooks(extensions.StoreHooks{
		ReadChat: func(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error {
			if chatID != "chat1" {
				return apperr.NotFound("chat not found")
			}
			return db.Read(ctx, fn)
		},
		WriteChat: func(ctx context.Context, chatID string, fn func(tx storage.Tx) error) error {
			if chatID != "chat1" {
				return apperr.NotFound("chat not found")
			}
			return db.Write(ctx, fn)
		},
		Definitions: func(ctx context.Context, tx storage.Tx) ([]extensions.Definition, error) {
			return defs, nil
		},
	})
	r := commands.NewRegistry()
	r.SetStoreExecutor(mgr)

	res, err := r.Execute(ctx, `/store demo.stats stats hero set --rev 0 {"hp": 10}`,
		commands.RequestMeta{ChatID: "chat1", Context: commands.ContextComposer})
	if err != nil || res.Kind != commands.ResultToast || res.Message == "" {
		t.Fatalf("store set result = %+v, %v", res, err)
	}
	if res.Data["ext_uid"] != "demo.stats" || res.Data["namespace"] != "stats" ||
		res.Data["entry"] != "hero" || res.Data["revision"] != int64(1) {
		t.Fatalf("store set data = %+v", res.Data)
	}
	if value, ok := res.Data["value"].(json.RawMessage); !ok || string(value) != `{"hp":10}` {
		t.Fatalf("store set value = %#v", res.Data["value"])
	}

	res, err = r.Execute(ctx, `/store demo.stats stats hero get`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextGenerated,
	})
	if err != nil || res.Kind != commands.ResultToast || res.Message == "" ||
		res.Data["revision"] != int64(1) {
		t.Fatalf("store get result = %+v, %v", res, err)
	}

	// Upsert omitted rev increments revision.
	res, err = r.Execute(ctx, `/store demo.stats stats hero set {"hp": 20}`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextRule,
	})
	if err != nil || res.Data["revision"] != int64(2) {
		t.Fatalf("store upsert result = %+v, %v", res, err)
	}
	if value, ok := res.Data["value"].(json.RawMessage); !ok || string(value) != `{"hp":20}` {
		t.Fatalf("store upsert value = %#v", res.Data["value"])
	}

	// Duplicate create conflicts with current.
	_, err = r.Execute(ctx, `/store demo.stats stats hero set --rev 0 {"hp":1}`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("store duplicate create = %v; want conflict", err)
	}
	if ae, _ := apperr.From(err); ae == nil || ae.Details["current"] == nil {
		t.Fatalf("store conflict missing current: %v", err)
	}

	// Schema-invalid and unknown target errors.
	if _, err := r.Execute(ctx, `/store demo.stats stats hero set {"mood":"calm"}`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("store schema invalid = %v; want validation", err)
	}
	if _, err := r.Execute(ctx, `/store missing stats hero get`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("store unknown definition = %v; want not_found", err)
	}
	if _, err := r.Execute(ctx, `/store demo.stats missing hero get`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("store unknown namespace = %v; want not_found", err)
	}
	if _, err := r.Execute(ctx, `/store demo.stats stats hero get`, commands.RequestMeta{
		Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("store missing chat id = %v; want validation", err)
	}
	if _, err := r.Execute(ctx, `/store demo.stats stats hero get`, commands.RequestMeta{
		ChatID: "missing", Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("store missing chat = %v; want not_found", err)
	}

	// Delete stale revision conflicts; unconditional delete removes record.
	_, err = r.Execute(ctx, `/store demo.stats stats hero delete --rev 1`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	})
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("store delete stale = %v; want conflict", err)
	}
	res, err = r.Execute(ctx, `/store demo.stats stats hero delete`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	})
	if err != nil || res.Kind != commands.ResultToast || res.Data["revision"] != int64(2) {
		t.Fatalf("store delete result = %+v, %v", res, err)
	}
	if _, err := r.Execute(ctx, `/store demo.stats stats hero get`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("store get deleted = %v; want not_found", err)
	}

	// Missing hooks make the executor not_configured.
	bare := extensions.NewManager(clock)
	r.SetStoreExecutor(bare)
	if _, err := r.Execute(ctx, `/store demo.stats stats hero get`, commands.RequestMeta{
		ChatID: "chat1", Context: commands.ContextComposer,
	}); !apperr.Is(err, apperr.CodeNotConfigured) {
		t.Fatalf("store without hooks = %v; want not_configured", err)
	}
}
