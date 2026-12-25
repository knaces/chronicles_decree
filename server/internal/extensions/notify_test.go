package extensions_test

import (
	"context"
	"testing"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/commands"
	"chronicles-decree/server/internal/extensions"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

type storeNotifyHarness struct {
	db  *storage.DB
	mgr *extensions.Manager
	r   *commands.Registry
}

func newStoreNotifyHarness(t *testing.T) *storeNotifyHarness {
	t.Helper()
	ctx := context.Background()
	db := openChatDB(t)
	clock, _ := newTestClock()
	mgr := extensions.NewManager(clock)
	defs := parseDefs(t, statsDefinition)
	mgr.SetStoreHooks(extensions.StoreHooks{
		ReadChat: func(_ context.Context, chatID string, fn func(tx storage.Tx) error) error {
			if chatID != "chat1" {
				return apperr.NotFound("chat not found")
			}
			return db.Read(ctx, fn)
		},
		WriteChat: func(_ context.Context, chatID string, fn func(tx storage.Tx) error) error {
			if chatID != "chat1" {
				return apperr.NotFound("chat not found")
			}
			return db.Write(ctx, fn)
		},
		Definitions: func(_ context.Context, _ storage.Tx) ([]extensions.Definition, error) {
			return defs, nil
		},
	})
	r := commands.NewRegistry()
	r.SetStoreExecutor(mgr)
	return &storeNotifyHarness{db: db, mgr: mgr, r: r}
}

func TestStoreExecutorNotifierPostCommitAndSuppression(t *testing.T) {
	ctx := context.Background()
	h := newStoreNotifyHarness(t)

	type note struct {
		chatID string
		change scroll.Change
	}
	var notes []note
	var observed []string
	h.mgr.SetNotifier(func(chatID string, change scroll.Change) {
		notes = append(notes, note{chatID: chatID, change: change})
		// Read through a fresh read transaction: notification must only run
		// after WriteChat has committed.
		var rec extensions.Record
		err := h.db.Read(ctx, func(tx storage.Tx) error {
			var err error
			rec, err = h.mgr.Get(ctx, tx, "demo.stats", "stats", "hero")
			return err
		})
		switch {
		case err == nil:
			observed = append(observed, "record:"+rec.ValueJSON)
		case apperr.Is(err, apperr.CodeNotFound):
			observed = append(observed, "missing")
		default:
			observed = append(observed, "error:"+err.Error())
		}
	})
	meta := func(chatID string) commands.RequestMeta {
		return commands.RequestMeta{ChatID: chatID, Context: commands.ContextComposer}
	}
	wantRef := "demo.stats/stats/hero"

	// Committed set notifies once with the extension change shape.
	res, err := h.r.Execute(ctx, `/store demo.stats stats hero set --rev 0 {"hp": 10}`, meta("chat1"))
	if err != nil || res.Kind != commands.ResultToast || res.Data["revision"] != int64(1) {
		t.Fatalf("store set = %+v, %v", res, err)
	}
	if len(notes) != 1 {
		t.Fatalf("notifications after set = %d, want 1", len(notes))
	}
	if notes[0].chatID != "chat1" || notes[0].change.ChatID != "chat1" ||
		notes[0].change.Kind != scroll.ChangeExtension || notes[0].change.RefID != wantRef {
		t.Fatalf("set notification = %+v", notes[0])
	}
	if len(observed) != 1 || observed[0] != `record:{"hp":10}` {
		t.Fatalf("set notification did not run after commit: %v", observed)
	}

	// get never notifies.
	if _, err := h.r.Execute(ctx, `/store demo.stats stats hero get`, meta("chat1")); err != nil {
		t.Fatalf("store get: %v", err)
	}
	// Parse failure never notifies.
	if _, err := h.r.Execute(ctx, `/store demo.stats stats hero set {bad`, meta("chat1")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("store parse failure = %v; want validation", err)
	}
	// Validation failure inside the write transaction rolls back and never notifies.
	if _, err := h.r.Execute(ctx, `/store demo.stats stats hero set {"mood":"calm"}`, meta("chat1")); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("store validation failure = %v; want validation", err)
	}
	// WriteChat failure never notifies.
	if _, err := h.r.Execute(ctx, `/store demo.stats stats hero set {"hp": 1}`, meta("missing")); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("store WriteChat failure = %v; want not_found", err)
	}
	if len(notes) != 1 {
		t.Fatalf("non-mutating/failed calls notified: %+v", notes)
	}

	// Committed delete notifies after the row is gone.
	res, err = h.r.Execute(ctx, `/store demo.stats stats hero delete --rev 1`, meta("chat1"))
	if err != nil || res.Kind != commands.ResultToast {
		t.Fatalf("store delete = %+v, %v", res, err)
	}
	if len(notes) != 2 {
		t.Fatalf("notifications after delete = %d, want 2", len(notes))
	}
	if notes[1].chatID != "chat1" || notes[1].change.ChatID != "chat1" ||
		notes[1].change.Kind != scroll.ChangeExtension || notes[1].change.RefID != wantRef {
		t.Fatalf("delete notification = %+v", notes[1])
	}
	if len(observed) != 2 || observed[1] != "missing" {
		t.Fatalf("delete notification did not run after commit: %v", observed)
	}
	// Failed delete (missing record) never notifies.
	if _, err := h.r.Execute(ctx, `/store demo.stats stats hero delete`, meta("chat1")); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("store delete missing = %v; want not_found", err)
	}
	if len(notes) != 2 {
		t.Fatalf("failed delete notified: %+v", notes)
	}
}

func TestStoreExecutorNilNotifierNoOp(t *testing.T) {
	ctx := context.Background()
	h := newStoreNotifyHarness(t)
	meta := commands.RequestMeta{ChatID: "chat1", Context: commands.ContextComposer}
	res, err := h.r.Execute(ctx, `/store demo.stats stats hero set --rev 0 {"hp": 7}`, meta)
	if err != nil || res.Kind != commands.ResultToast || res.Data["revision"] != int64(1) {
		t.Fatalf("store set without notifier = %+v, %v", res, err)
	}
	res, err = h.r.Execute(ctx, `/store demo.stats stats hero delete`, meta)
	if err != nil || res.Kind != commands.ResultToast {
		t.Fatalf("store delete without notifier = %+v, %v", res, err)
	}
	// Verify the mutation actually landed/rolled through the normal path.
	var records []extensions.Record
	readDB(t, h.db, func(tx storage.Tx) error {
		var err error
		records, err = h.mgr.ListRecords(ctx, tx)
		return err
	})
	if len(records) != 0 {
		t.Fatalf("records after nil-notifier delete = %+v", records)
	}
}

func TestDeclaredCommandWritesItsNamespace(t *testing.T) {
	ctx := context.Background()
	h := newStoreNotifyHarness(t)
	defs := parseDefs(t, `{
		"ext_uid": "demo.stats",
		"namespaces": [{"name": "stats", "schema": {"type": "object", "properties": {"hp": {"type": "number"}}}}],
		"commands": [
			{"name": "hp", "target": "stats", "args_schema": {"type": "object", "required": ["hp"]}},
			{"name": "hint"}
		]
	}`)
	hooks := extensions.StoreHooks{
		ReadChat: func(ctx context.Context, _ string, fn func(tx storage.Tx) error) error { return h.db.Read(ctx, fn) },
		WriteChat: func(ctx context.Context, _ string, fn func(tx storage.Tx) error) error {
			return h.db.Write(ctx, fn)
		},
		Definitions: func(context.Context, storage.Tx) ([]extensions.Definition, error) { return defs, nil },
	}
	h.mgr.SetStoreHooks(hooks)
	r := commands.NewRegistry()
	r.SetStoreExecutor(h.mgr)
	meta := commands.RequestMeta{ChatID: "chat1", Context: commands.ContextGenerated}

	res, err := r.Execute(ctx, `/hp hero set {"hp": 7}`, meta)
	if err != nil || res.Data["ext_uid"] != "demo.stats" || res.Data["namespace"] != "stats" || res.Data["entry"] != "hero" {
		t.Fatalf("/hp set = %+v, %v", res, err)
	}
	// args_schema is stricter than the namespace schema; /store ignores it.
	if _, err := r.Execute(ctx, `/hp hero set {}`, meta); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("/hp without hp = %v; want validation", err)
	}
	if _, err := r.Execute(ctx, `/db ext demo.stats stats hero set {}`, meta); err != nil {
		t.Fatalf("/db ext set: %v", err)
	}
	if _, err := r.Execute(ctx, "/hint hero get", meta); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("command without target = %v; want unknown command", err)
	}
}
