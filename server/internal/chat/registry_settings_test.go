package chat

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/scroll"
	"chronicles-decree/server/internal/storage"
)

func TestCreateChatSnapshotsAndGreeting(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hello there", "Second greeting"}})
	env.connections["c1"] = true
	env.promptbooks["p1"] = true
	env.promptbooks["p2"] = true

	idx := 1
	chat := env.createChat(CreateInput{
		Name:           "  Chat A  ",
		UniverseID:     " u1 ",
		Scenario:       " night ",
		ConnectionID:   " c1 ",
		PromptbookRefs: []string{"p1", " p2 ", "p1", ""},
		GreetingIndex:  &idx,
	})
	if chat.Name != "Chat A" || chat.Revision != 1 || chat.CreatedAt != env.nowMs() || chat.UpdatedAt != env.nowMs() {
		t.Fatalf("created chat = %+v", chat)
	}
	got, err := env.mgr.Get(ctx, chat.ID)
	if err != nil || !reflect.DeepEqual(got, chat) {
		t.Fatalf("Get = %+v, %v; want %+v", got, err, chat)
	}
	st := env.state(chat.ID, 0)
	if st.Settings.Revision != 1 || st.Settings.UpdatedAt != env.nowMs() {
		t.Fatalf("settings revision meta = %+v", st.Settings)
	}
	if settingsStrings(t, st.Settings, "promptbook.refs") == nil {
		t.Fatal("promptbook.refs missing")
	}
	refs := settingsStrings(t, st.Settings, "promptbook.refs")
	if len(refs) != 2 || refs[0] != "p1" || refs[1] != "p2" {
		t.Fatalf("promptbook.refs = %v, want [p1 p2]", refs)
	}
	if got := st.Settings.Values["universe_id"]; got != "u1" {
		t.Fatalf("universe_id = %#v", got)
	}
	if got := st.Settings.Values["scenario"]; got != "night" {
		t.Fatalf("scenario = %#v", got)
	}
	if got := st.Settings.Values["connection_id"]; got != "c1" {
		t.Fatalf("connection_id = %#v", got)
	}
	greetings := settingsStrings(t, st.Settings, "greetings")
	if len(greetings) != 2 || greetings[0] != "Hello there" || greetings[1] != "Second greeting" {
		t.Fatalf("greetings = %v", greetings)
	}
	if got := settingsInt(t, st.Settings, "greeting_index"); got != 1 {
		t.Fatalf("greeting_index = %d, want 1", got)
	}
	if len(st.Rows) != 1 {
		t.Fatalf("rows = %d, want 1 greeting row", len(st.Rows))
	}
	row := st.Rows[0]
	if row.Role != "assistant" || row.Origin != "greeting" || row.Meta.Phase != "greeting" ||
		row.Author != "Mira" || row.Text != "Second greeting" || row.Position != 0 ||
		row.Parent != "" || row.TurnOrdinal != 0 || row.Revision != 1 {
		t.Fatalf("greeting row = %+v", row)
	}
	hits, err := env.mgr.SearchChat(ctx, chat.ID, "Second", 0)
	if err != nil || len(hits) != 1 || hits[0].Row.ID != row.ID {
		t.Fatalf("search greeting = %+v, %v", hits, err)
	}

	// Default creation with no universe/scenario writes normalized empty values
	// and no greeting row. connection_id is a live override; omitted creation
	// leaves it absent so the profile chat.connection_id default is inherited.
	def := env.createChat(CreateInput{Name: "Defaults"})
	defState := env.state(def.ID, 0)
	if len(defState.Rows) != 0 {
		t.Fatalf("default chat rows = %d, want 0", len(defState.Rows))
	}
	for key, want := range map[string]any{
		"universe_id": "",
		"scenario":    "",
	} {
		if got, ok := defState.Settings.Values[key]; !ok || got != want {
			t.Fatalf("default settings %s = %#v (present %v), want %#v", key, got, ok, want)
		}
	}
	if got, ok := defState.Settings.Values["connection_id"]; ok {
		t.Fatalf("default settings connection_id = %#v, want absent (inherit profile default)", got)
	}
	if refs := settingsStrings(t, defState.Settings, "promptbook.refs"); len(refs) != 0 {
		t.Fatalf("default promptbook.refs = %v", refs)
	}
	if greetings := settingsStrings(t, defState.Settings, "greetings"); len(greetings) != 0 {
		t.Fatalf("default greetings = %v", greetings)
	}
	if idx := settingsInt(t, defState.Settings, "greeting_index"); idx != 0 {
		t.Fatalf("default greeting_index = %d", idx)
	}

	// Explicit greeting_index 0 with no greetings is allowed; any other index
	// is rejected.
	zero := 0
	env.createChat(CreateInput{Name: "Zero", GreetingIndex: &zero})
}

func TestCreateChatValidation(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"g1", "g2"}})
	env.connections["c1"] = true
	env.promptbooks["p1"] = true
	neg := -1
	tooBig := 2
	oneNoGreetings := 1

	cases := []struct {
		name string
		in   CreateInput
	}{
		{"blank name", CreateInput{Name: "   "}},
		{"unknown universe", CreateInput{Name: "x", UniverseID: "missing"}},
		{"scenario without universe", CreateInput{Name: "x", Scenario: "night"}},
		{"unknown scenario", CreateInput{Name: "x", UniverseID: "u1", Scenario: "day"}},
		{"unknown connection", CreateInput{Name: "x", ConnectionID: "missing"}},
		{"unknown promptbook", CreateInput{Name: "x", PromptbookRefs: []string{"p1", "missing"}}},
		{"negative greeting index", CreateInput{Name: "x", UniverseID: "u1", Scenario: "night", GreetingIndex: &neg}},
		{"greeting index too large", CreateInput{Name: "x", UniverseID: "u1", Scenario: "night", GreetingIndex: &tooBig}},
		{"greeting index without greetings", CreateInput{Name: "x", GreetingIndex: &oneNoGreetings}},
	}
	for _, tc := range cases {
		if _, err := env.mgr.Create(ctx, tc.in); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s: err = %v, want validation", tc.name, err)
		}
	}
	list, err := env.mgr.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 0 {
		t.Fatalf("failed creates left %d chats", len(list))
	}
	if files := env.chatFiles(); len(files) != 0 {
		t.Fatalf("failed creates left chat files: %v", files)
	}
}

func TestCreateChatInitHookTxAndCleanup(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"hi"}})
	// Hooks seed the roster the greeting is expanded with, so they run first.
	var seenSettings string
	var seenGreetings int
	env.mgr.hooks.InitChat = append(env.mgr.hooks.InitChat, func(ctx context.Context, tx storage.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT data_json FROM chat_settings WHERE id = 1`).Scan(&seenSettings); err != nil {
			return err
		}
		var n int
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat_row WHERE origin = 'greeting'`).Scan(&n); err != nil {
			return err
		}
		seenGreetings = n
		return nil
	})
	chat := env.createChat(CreateInput{Name: "With hook", UniverseID: "u1", Scenario: "night"})
	if !strings.Contains(seenSettings, `"universe_id":"u1"`) || seenGreetings != 0 {
		t.Fatalf("hook saw settings=%q greetings=%d", seenSettings, seenGreetings)
	}
	_ = chat

	// Failing hook rolls back settings/greeting and removes the new chat files.
	env.mgr.hooks.InitChat = append(env.mgr.hooks.InitChat, func(ctx context.Context, tx storage.Tx) error {
		return apperr.Internal(errString("init failed"))
	})
	beforeFiles := len(env.chatFiles())
	if _, err := env.mgr.Create(ctx, CreateInput{Name: "Fails", UniverseID: "u1", Scenario: "night"}); err == nil {
		t.Fatal("Create with failing hook = nil, want error")
	}
	if got := len(env.chatFiles()); got != beforeFiles {
		t.Fatalf("chat files after failed create = %d, want %d", got, beforeFiles)
	}
	list, _ := env.mgr.List(ctx)
	if len(list) != 1 {
		t.Fatalf("registry chats after failed create = %d, want 1", len(list))
	}
}

type errString string

func (e errString) Error() string { return string(e) }

func TestChatListUpdateDeleteAndDeleteRetry(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	a := env.createChat(CreateInput{Name: "A"})
	env.clock.Advance(time.Millisecond)
	b := env.createChat(CreateInput{Name: "B"})
	list, err := env.mgr.List(ctx)
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(list) != 2 || list[0].ID != b.ID || list[1].ID != a.ID {
		t.Fatalf("List order = %+v, want newest B first", list)
	}

	// Update CAS.
	env.clock.Advance(time.Millisecond)
	if _, err := env.mgr.Update(ctx, a.ID, 99, "New"); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Update stale revision err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(Chat)
		if !ok || cur.ID != a.ID || cur.Revision != 1 || cur.Name != "A" {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
	}
	if _, err := env.mgr.Update(ctx, a.ID, 1, "   "); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("Update blank name err = %v, want validation", err)
	}
	updated, err := env.mgr.Update(ctx, a.ID, 1, "  Renamed  ")
	if err != nil {
		t.Fatalf("Update: %v", err)
	}
	if updated.Name != "Renamed" || updated.Revision != 2 || updated.UpdatedAt != env.nowMs() {
		t.Fatalf("updated = %+v", updated)
	}
	// Rename bumps updated_at so A now lists first on tie-free clock.
	list, _ = env.mgr.List(ctx)
	if list[0].ID != a.ID {
		t.Fatalf("List after update order = %+v, want %q first", list, a.ID)
	}
	if _, err := env.mgr.Update(ctx, "missing", 1, "x"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Update missing err = %v, want not_found", err)
	}

	// Delete CAS conflict returns current.
	ch, unsub := env.subscribeChanges()
	defer unsub()
	if err := env.mgr.Delete(ctx, a.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Delete stale err = %v, want conflict", err)
	}
	if path, _ := env.store.Path(a.ID); fileExists(path) != true {
		t.Fatal("stale Delete removed files")
	}
	if err := env.mgr.Delete(ctx, a.ID, 2); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if path, _ := env.store.Path(a.ID); fileExists(path) {
		t.Fatal("Delete left chat file")
	}
	if _, err := env.mgr.Get(ctx, a.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after delete err = %v, want not_found", err)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].ChatID != a.ID ||
		changes[0].OldestTouched != "" || changes[0].RefID != "" {
		t.Fatalf("delete changes = %+v", changes)
	}

	// Delete-retry: registry row exists but files are absent; Delete succeeds.
	if err := env.store.Delete(ctx, b.ID); err != nil {
		t.Fatalf("store.Delete setup: %v", err)
	}
	if err := env.mgr.Delete(ctx, b.ID, 1); err != nil {
		t.Fatalf("Delete retry with missing files: %v", err)
	}
	if _, err := env.mgr.Get(ctx, b.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after retry delete err = %v", err)
	}
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func TestChatDeleteCASFailureAfterFileDeletionIsRetryable(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Race"})
	held, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire held session: %v", err)
	}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	done := make(chan error, 1)
	go func() { done <- env.mgr.Delete(ctx, chat.ID, 1) }()
	waitEntryRefs(t, env.store, chat.ID, 2)

	// Simulate a registry revision bump while Delete is serialized before its
	// files are removed; its final profile CAS must fail typed after deletion.
	if err := env.profile.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE chat SET name = 'Renamed', updated_at = ?, revision = 2 WHERE id = ?`,
			env.nowMs(), chat.ID)
		return err
	}); err != nil {
		held.Release()
		t.Fatalf("bump registry revision: %v", err)
	}
	held.Release()

	err = <-done
	if !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("Delete after CAS loss err = %v, want conflict", err)
	}
	ae := mustAppErr(t, err, apperr.CodeConflict)
	cur, ok := ae.Details["current"].(Chat)
	if !ok || cur.ID != chat.ID || cur.Revision != 2 || cur.Name != "Renamed" {
		t.Fatalf("Delete CAS conflict current = %#v", ae.Details["current"])
	}
	path, _ := env.store.Path(chat.ID)
	if fileExists(path) {
		t.Fatal("file-first Delete left chat file after profile CAS failure")
	}
	if _, err := env.mgr.Get(ctx, chat.ID); err != nil {
		t.Fatalf("registry row not retryable after CAS failure: %v", err)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("CAS-failed Delete published %+v", changes)
	}

	// Retry with the current revision through the missing-files path completes.
	if err := env.mgr.Delete(ctx, chat.ID, 2); err != nil {
		t.Fatalf("retry Delete: %v", err)
	}
	if _, err := env.mgr.Get(ctx, chat.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after retry Delete err = %v, want not_found", err)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].ChatID != chat.ID {
		t.Fatalf("retry Delete changes = %+v", changes)
	}
}

func TestChatDeleteSerializesWithConcurrentUpdate(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Serial"})
	held, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire held session: %v", err)
	}
	deleteDone := make(chan error, 1)
	go func() { deleteDone <- env.mgr.Delete(ctx, chat.ID, 1) }()
	waitEntryRefs(t, env.store, chat.ID, 2)
	updateDone := make(chan error, 1)
	go func() {
		_, uerr := env.mgr.Update(ctx, chat.ID, 1, "Renamed")
		updateDone <- uerr
	}()
	held.Release()
	if err := recvErr(t, deleteDone); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if err := recvErr(t, updateDone); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("concurrent Update after serialized Delete err = %v, want not_found", err)
	}
	if _, err := env.mgr.Get(ctx, chat.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after serialized delete err = %v", err)
	}
	if path, _ := env.store.Path(chat.ID); fileExists(path) {
		t.Fatal("serialized Delete left chat file")
	}

	// Update finishing first bumps revision; stale Delete conflicts without
	// removing files, and the current-revision Delete completes.
	chat2 := env.createChat(CreateInput{Name: "Before"})
	updated, err := env.mgr.Update(ctx, chat2.ID, 1, "Renamed")
	if err != nil || updated.Revision != 2 {
		t.Fatalf("Update before delete = %+v, %v", updated, err)
	}
	if err := env.mgr.Delete(ctx, chat2.ID, 1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale Delete err = %v, want conflict", err)
	}
	if path, _ := env.store.Path(chat2.ID); !fileExists(path) {
		t.Fatal("stale Delete removed files before CAS")
	}
	if err := env.mgr.Delete(ctx, chat2.ID, 2); err != nil {
		t.Fatalf("current-revision Delete: %v", err)
	}
}

func TestDeleteChatHookFailureLeavesRegistryRetryable(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "HookDelete"})

	var calls []string
	failHook := true
	env.mgr.hooks.DeleteChat = append(env.mgr.hooks.DeleteChat,
		func(ctx context.Context, chatID string) error {
			calls = append(calls, "hook-1")
			path, err := env.store.Path(chatID)
			if err != nil {
				return err
			}
			if fileExists(path) {
				t.Errorf("DeleteChat hook ran before chat files were deleted for %s", chatID)
			}
			if failHook {
				return errString("chat delete hook failed")
			}
			return nil
		},
		func(ctx context.Context, chatID string) error {
			calls = append(calls, "hook-2")
			return nil
		},
	)
	ch, unsub := env.subscribeChanges()
	defer unsub()

	err := env.mgr.Delete(ctx, chat.ID, 1)
	if err == nil || err.Error() != "chat delete hook failed" {
		t.Fatalf("Delete with failing hook = %v, want hook error", err)
	}
	if !reflect.DeepEqual(calls, []string{"hook-1"}) {
		t.Fatalf("hook calls after failure = %v", calls)
	}
	path, _ := env.store.Path(chat.ID)
	if fileExists(path) {
		t.Fatal("files remain after hook failure")
	}
	if _, err := env.mgr.Get(ctx, chat.ID); err != nil {
		t.Fatalf("registry row lost after hook failure: %v", err)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("hook-failed Delete published %+v", changes)
	}

	failHook = false
	calls = nil
	if err := env.mgr.Delete(ctx, chat.ID, 1); err != nil {
		t.Fatalf("retry Delete after hook failure: %v", err)
	}
	if !reflect.DeepEqual(calls, []string{"hook-1", "hook-2"}) {
		t.Fatalf("retry hook calls = %v", calls)
	}
	if _, err := env.mgr.Get(ctx, chat.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after retry Delete err = %v, want not_found", err)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].ChatID != chat.ID {
		t.Fatalf("retry Delete changes = %+v", changes)
	}
}

func TestDeleteChatTxHookFailureRollsBackRegistryRetryable(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "TxHookDelete"})

	var txCalls, afterCalls []string
	failHook := true
	env.mgr.hooks.DeleteChatTx = append(env.mgr.hooks.DeleteChatTx,
		func(ctx context.Context, tx storage.Tx, chatID string) error {
			txCalls = append(txCalls, "tx-1")
			var n int
			if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM chat WHERE id = ?`, chatID).Scan(&n); err != nil {
				return err
			}
			if n != 0 {
				t.Errorf("DeleteChatTx hook ran before the registry row CAS delete for %s", chatID)
			}
			if failHook {
				return errString("chat delete tx hook failed")
			}
			return nil
		},
		func(ctx context.Context, tx storage.Tx, chatID string) error {
			txCalls = append(txCalls, "tx-2")
			return nil
		},
	)
	env.mgr.hooks.AfterDeleteChat = append(env.mgr.hooks.AfterDeleteChat,
		func(ctx context.Context, chatID string) {
			afterCalls = append(afterCalls, "after-1")
		},
	)
	ch, unsub := env.subscribeChanges()
	defer unsub()

	err := env.mgr.Delete(ctx, chat.ID, 1)
	if err == nil || err.Error() != "chat delete tx hook failed" {
		t.Fatalf("Delete with failing DeleteChatTx hook = %v, want hook error", err)
	}
	if !reflect.DeepEqual(txCalls, []string{"tx-1"}) {
		t.Fatalf("DeleteChatTx calls after failure = %v", txCalls)
	}
	if len(afterCalls) != 0 {
		t.Fatalf("AfterDeleteChat ran after failed delete: %v", afterCalls)
	}
	if _, err := env.mgr.Get(ctx, chat.ID); err != nil {
		t.Fatalf("registry row lost after DeleteChatTx failure: %v", err)
	}
	if changes := drainChanges(ch); len(changes) != 0 {
		t.Fatalf("DeleteChatTx-failed Delete published %+v", changes)
	}

	failHook = false
	txCalls = nil
	if err := env.mgr.Delete(ctx, chat.ID, 1); err != nil {
		t.Fatalf("retry Delete after DeleteChatTx failure: %v", err)
	}
	if !reflect.DeepEqual(txCalls, []string{"tx-1", "tx-2"}) {
		t.Fatalf("retry DeleteChatTx calls = %v", txCalls)
	}
	if !reflect.DeepEqual(afterCalls, []string{"after-1"}) {
		t.Fatalf("AfterDeleteChat calls = %v", afterCalls)
	}
	if _, err := env.mgr.Get(ctx, chat.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("Get after retry Delete err = %v, want not_found", err)
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeDeleted || changes[0].ChatID != chat.ID {
		t.Fatalf("retry Delete changes = %+v", changes)
	}
}

func TestRegisteredChatWithMissingFileReturnsNotFound(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Ghost"})
	if err := env.store.Delete(ctx, chat.ID); err != nil {
		t.Fatalf("store.Delete: %v", err)
	}
	path, _ := env.store.Path(chat.ID)
	if fileExists(path) {
		t.Fatal("chat file exists after store.Delete")
	}
	checks := []struct {
		name string
		run  func() error
	}{
		{"State", func() error { _, err := env.mgr.State(ctx, chat.ID, 0); return err }},
		{"RowsPage", func() error { _, err := env.mgr.RowsPage(ctx, chat.ID, nil, 0); return err }},
		{"GetSettings", func() error { _, err := env.mgr.GetSettings(ctx, chat.ID); return err }},
		{"PatchSettings", func() error {
			_, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"actions.toggles.db": true}, nil)
			return err
		}},
		{"SearchChat", func() error { _, err := env.mgr.SearchChat(ctx, chat.ID, "x", 0); return err }},
		{"ListLorebooks", func() error { _, err := env.mgr.ListLorebooks(ctx, chat.ID); return err }},
		{"ListStarred", func() error { _, err := env.mgr.ListStarred(ctx, chat.ID); return err }},
		{"AppendRow", func() error {
			_, err := env.mgr.AppendRow(ctx, chat.ID, RowInput{Role: "user", Text: "x"})
			return err
		}},
		{"EditRow", func() error { _, err := env.mgr.EditRow(ctx, chat.ID, "r", 1, "x"); return err }},
		{"DeleteRow", func() error { return env.mgr.DeleteRow(ctx, chat.ID, "r", 1) }},
		{"Continue", func() error { return env.mgr.Continue(ctx, chat.ID) }},
		{"Branch", func() error { _, err := env.mgr.Branch(ctx, chat.ID, "r", "n"); return err }},
	}
	for _, tc := range checks {
		if err := tc.run(); !apperr.Is(err, apperr.CodeNotFound) {
			t.Errorf("%s missing-file err = %v, want not_found", tc.name, err)
		}
	}
	if fileExists(path) {
		t.Fatal("missing-file reads recreated an empty chat database")
	}
	// Missing registry row is NotFound too.
	if _, err := env.mgr.GetSettings(ctx, "unknown-chat"); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown chat GetSettings err = %v", err)
	}
}

func TestSettingsPatchValidationClearAndCAS(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.promptbooks["p1"] = true
	env.promptbooks["p2"] = true
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"g1", "g2"}})
	env.addUniverse("u2", "Other", UniverseScenario{Name: "day", Greetings: []string{"d1"}})
	env.connections["c1"] = true
	chat := env.createChat(CreateInput{Name: "S", UniverseID: "u1", Scenario: "night"})

	invalidPatches := []struct {
		name  string
		patch map[string]any
		clear []string
	}{
		{"unknown key", map[string]any{"bogus": 1}, nil},
		{"unknown clear", nil, []string{"bogus"}},
		{"null value", map[string]any{"actions.toggles.db": nil}, nil},
		{"wrong type string", map[string]any{"universe_id": 5}, nil},
		{"wrong type bool", map[string]any{"actions.toggles.db": "true"}, nil},
		{"fractional int", map[string]any{"context.settings.max_tokens": 1.5}, nil},
		{"zero max", map[string]any{"context.settings.max_tokens": 0}, nil},
		{"negative rebuild", map[string]any{"context.settings.rebuild_turns": -1}, nil},
		{"negative greeting index", map[string]any{"greeting_index": -1}, nil},
		{"greeting index out of range", map[string]any{"greeting_index": 2}, nil},
		{"bad toggles", map[string]any{"toggles.instructions": map[string]any{"a": 1}}, nil},
		{"bad refs", map[string]any{"promptbook.refs": []any{"p1", 2}}, nil},
		{"unknown universe", map[string]any{"universe_id": "nope"}, nil},
		{"scenario without universe", map[string]any{"universe_id": "", "scenario": "night"}, nil},
		{"scenario not in universe", map[string]any{"scenario": "day"}, nil},
		{"unknown connection", map[string]any{"connection_id": "nope"}, nil},
		{"unknown promptbook ref", map[string]any{"promptbook.refs": []string{"p1", "nope"}}, nil},
	}
	for _, tc := range invalidPatches {
		if _, err := env.mgr.PatchSettings(ctx, chat.ID, 1, tc.patch, tc.clear); !apperr.Is(err, apperr.CodeValidation) {
			t.Errorf("%s: err = %v, want validation", tc.name, err)
		}
	}
	// CAS conflict returns current settings.
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, 5, map[string]any{"actions.toggles.db": true}, nil); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("CAS err = %v, want conflict", err)
	} else {
		ae, _ := apperr.From(err)
		cur, ok := ae.Details["current"].(Settings)
		if !ok || cur.Revision != 1 {
			t.Fatalf("conflict current = %#v", ae.Details["current"])
		}
	}

	ch, unsub := env.subscribeChanges()
	defer unsub()
	env.clock.Advance(time.Millisecond)
	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{
		"context.settings.max_tokens":    2048,
		"context.settings.rebuild_turns": 0,
		"toggles.instructions":           map[string]any{"intro": false, "keep": true},
		"toggles.promptbook":             map[string]bool{"p1": true},
		"regex.disabled":                 []string{"r1", "r2"},
		"actions.toggles.db":             true,
		"promptbook.refs":                []string{"p2", "p1", "p2", ""},
		"greeting_index":                 1,
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings: %v", err)
	}
	if settings.Revision != 2 || settings.UpdatedAt != env.nowMs() {
		t.Fatalf("settings meta = %+v", settings)
	}
	if settingsInt(t, settings, "context.settings.max_tokens") != 2048 {
		t.Fatalf("max_tokens = %v", settings.Values["context.settings.max_tokens"])
	}
	if settingsInt(t, settings, "context.settings.rebuild_turns") != 0 {
		t.Fatalf("rebuild_turns = %v", settings.Values["context.settings.rebuild_turns"])
	}
	if got := settings.Values["actions.toggles.db"]; got != true {
		t.Fatalf("actions.toggles.db = %#v", got)
	}
	refs := settingsStrings(t, settings, "promptbook.refs")
	if len(refs) != 2 || refs[0] != "p2" || refs[1] != "p1" {
		t.Fatalf("refs = %v", refs)
	}
	tog, ok := settings.Values["toggles.instructions"].(map[string]any)
	if !ok || tog["intro"] != false || tog["keep"] != true {
		t.Fatalf("toggles.instructions = %#v", settings.Values["toggles.instructions"])
	}
	if got := settings.Values["universe_id"]; got != "u1" {
		t.Fatalf("universe_id not preserved: %#v", got)
	}
	changes := drainChanges(ch)
	if len(changes) == 0 || changes[len(changes)-1].Kind != scroll.ChangeSettings {
		t.Fatalf("changes = %+v", changes)
	}

	// Clear wins over patch value for the same key, preserves other keys.
	env.clock.Advance(time.Millisecond)
	settings, err = env.mgr.PatchSettings(ctx, chat.ID, 2, map[string]any{
		"actions.toggles.db": true,
		"regex.disabled":     []string{"x"},
	}, []string{"actions.toggles.db", "regex.disabled", "toggles.promptbook"})
	if err != nil {
		t.Fatalf("PatchSettings clear: %v", err)
	}
	if _, ok := settings.Values["actions.toggles.db"]; ok {
		t.Fatalf("clear did not win over patch: %v", settings.Values)
	}
	if _, ok := settings.Values["regex.disabled"]; ok {
		t.Fatalf("regex.disabled still present: %v", settings.Values)
	}
	if _, ok := settings.Values["toggles.promptbook"]; ok {
		t.Fatalf("toggles.promptbook still present: %v", settings.Values)
	}
	if _, ok := settings.Values["toggles.instructions"]; !ok {
		t.Fatalf("unrelated key removed: %v", settings.Values)
	}

	// Valid universe/scenario switch and connection/reference updates.
	settings, err = env.mgr.PatchSettings(ctx, chat.ID, 3, map[string]any{
		"universe_id":   "u2",
		"scenario":      "day",
		"connection_id": "c1",
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings switch universe: %v", err)
	}
	if settings.Values["universe_id"] != "u2" || settings.Values["scenario"] != "day" {
		t.Fatalf("switch result = %v", settings.Values)
	}
	// Switching universe to empty while scenario remains is rejected.
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{"universe_id": ""}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("clear universe with scenario err = %v, want validation", err)
	}
}

func TestSettingsGreetingVariantUpdatesNewestGreeting(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hello", "Second"}})
	chat := env.createChat(CreateInput{Name: "G", UniverseID: "u1", Scenario: "night"})
	st := env.state(chat.ID, 0)
	firstGreeting := st.Rows[0]
	if firstGreeting.Text != "Hello" {
		t.Fatalf("initial greeting = %q", firstGreeting.Text)
	}

	// Seed compression state + lease to prove the greeting edit clears it.
	env.seedRowCompression(chat.ID, firstGreeting.ID, "sum", "comp", "model", env.nowMs()+100000)
	env.clock.Advance(time.Millisecond)
	ch, unsub := env.subscribeChanges()
	defer unsub()
	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"greeting_index": 1}, nil)
	if err != nil {
		t.Fatalf("Patch greeting_index: %v", err)
	}
	if settingsInt(t, settings, "greeting_index") != 1 {
		t.Fatalf("greeting_index = %v", settings.Values["greeting_index"])
	}
	row := env.chatRowInDB(chat.ID, firstGreeting.ID)
	if row.Text != "Second" || row.Revision != 2 || row.UpdatedAt != env.nowMs() ||
		row.Summary != "" || row.CompressedText != "" || row.CompressedAt != 0 || row.CompressedModel != "" {
		t.Fatalf("updated greeting row = %+v", row)
	}
	if env.leaseExists(chat.ID, firstGreeting.ID) {
		t.Fatal("greeting edit did not revoke compression lease")
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "Hello", 0); len(hits) != 0 {
		t.Fatalf("old greeting text still indexed: %+v", hits)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "Second", 0); len(hits) != 1 {
		t.Fatalf("new greeting text not indexed: %+v", hits)
	}
	changes := drainChanges(ch)
	var sawEdited, sawSettings bool
	for _, c := range changes {
		switch {
		case c.Kind == scroll.ChangeEdited && c.OldestTouched == firstGreeting.ID:
			sawEdited = true
		case c.Kind == scroll.ChangeSettings:
			sawSettings = true
		}
	}
	if !sawEdited || !sawSettings {
		t.Fatalf("changes = %+v, want edited+settings", changes)
	}

	// Older greeting rows are sealed: append a newer greeting boundary row and
	// change variants; only the newest greeting row's text changes.
	newer := env.appendRow(chat.ID, RowInput{
		Role: "assistant", Author: "Mira", Text: "Newest Greeting", Origin: "greeting", Meta: RowMeta{Phase: "greeting"},
	})
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{"greeting_index": 0}, nil); err != nil {
		t.Fatalf("Patch greeting_index back: %v", err)
	}
	older := env.chatRowInDB(chat.ID, firstGreeting.ID)
	if older.Text != "Second" || older.Revision != 2 {
		t.Fatalf("older greeting row changed: %+v", older)
	}
	newest := env.chatRowInDB(chat.ID, newer.ID)
	if newest.Text != "Hello" || newest.Revision != 2 {
		t.Fatalf("newest greeting row = %+v, want Hello rev2", newest)
	}

	// Patching greetings snapshot updates newest greeting; clearing to empty
	// validates greeting_index against empty list.
	cur, _ := env.mgr.GetSettings(ctx, chat.ID)
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, cur.Revision, map[string]any{"greetings": []string{"Only"}}, []string{"greeting_index"}); err != nil {
		t.Fatalf("Patch greetings with clear index: %v", err)
	}
	newest = env.chatRowInDB(chat.ID, newer.ID)
	if newest.Text != "Only" {
		t.Fatalf("greeting after snapshot patch = %q, want Only", newest.Text)
	}
	cur, _ = env.mgr.GetSettings(ctx, chat.ID)
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, cur.Revision, map[string]any{"greetings": []string{"a", "b"}}, []string{"greeting_index"}); err != nil {
		t.Fatalf("Patch greetings 2: %v", err)
	}
	cur, _ = env.mgr.GetSettings(ctx, chat.ID)
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, cur.Revision, map[string]any{"greeting_index": 2}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("greeting_index out of range err = %v", err)
	}
}

func TestSettingsPatchGreetingClearingLeavesNewestRowUntouched(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hello"}})
	chat := env.createChat(CreateInput{Name: "G", UniverseID: "u1", Scenario: "night"})
	row := env.rows(chat.ID)[0]
	env.seedRowCompression(chat.ID, row.ID, "sum", "comp", "model", env.nowMs()+100000)
	env.clock.Advance(time.Millisecond)
	ch, unsub := env.subscribeChanges()
	defer unsub()
	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, nil, []string{"greetings", "greeting_index"})
	if err != nil {
		t.Fatalf("clear greetings: %v", err)
	}
	if _, present := settings.Values["greetings"]; present {
		t.Fatalf("cleared greetings still present: %v", settings.Values)
	}
	if got := env.chatRowInDB(chat.ID, row.ID); got.Text != "Hello" || got.Revision != row.Revision ||
		got.Summary != "sum" || got.CompressedText != "comp" || got.CompressedModel != "model" {
		t.Fatalf("clearing greetings modified newest greeting row: %+v", got)
	}
	if !env.leaseExists(chat.ID, row.ID) {
		t.Fatal("clearing greetings revoked greeting lease")
	}
	changes := drainChanges(ch)
	if len(changes) != 1 || changes[0].Kind != scroll.ChangeSettings {
		t.Fatalf("clear greetings changes = %+v, want only settings", changes)
	}
	// Clearing greeting_index alone (empty greetings already) also leaves the
	// row untouched.
	settings, err = env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, nil, []string{"greeting_index"})
	if err != nil {
		t.Fatalf("clear greeting_index: %v", err)
	}
	if got := env.chatRowInDB(chat.ID, row.ID); got.Text != "Hello" || got.Revision != row.Revision {
		t.Fatalf("clearing greeting_index modified row: %+v", got)
	}
	if chgs := drainChanges(ch); len(chgs) != 1 || chgs[0].Kind != scroll.ChangeSettings {
		t.Fatalf("clear index changes = %+v, want only settings", chgs)
	}
	_ = settings
}

func TestSettingsPatchGreetingCreatesRowWhenMissing(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"Hello", "Second"}})
	// Universe set without a scenario: no greeting row exists at creation.
	chat := env.createChat(CreateInput{Name: "NoGreet", UniverseID: "u1"})
	env.appendRow(chat.ID, RowInput{Role: "user", Text: "first user", Position: posPtr(0)})
	if rows := env.rows(chat.ID); len(rows) != 1 {
		t.Fatalf("precondition rows = %+v, want only user row", rowIDs(rows))
	}
	ch, unsub := env.subscribeChanges()
	defer unsub()
	env.clock.Advance(time.Millisecond)
	settings, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{
		"greetings":      []string{"Hello", "Second"},
		"greeting_index": 1,
	}, nil)
	if err != nil {
		t.Fatalf("PatchSettings add greetings: %v", err)
	}
	if settingsInt(t, settings, "greeting_index") != 1 {
		t.Fatalf("greeting_index = %v", settings.Values["greeting_index"])
	}
	rows := env.rows(chat.ID)
	if len(rows) != 2 {
		t.Fatalf("rows after greeting create = %v, want 2", rowIDs(rows))
	}
	greeting := rows[1]
	if greeting.Role != "assistant" || greeting.Origin != "greeting" || greeting.Meta.Phase != "greeting" ||
		greeting.Author != "Mira" || greeting.Text != "Second" || greeting.Position != 1000 ||
		greeting.Parent != "" || greeting.TurnOrdinal != 1 || greeting.Revision != 1 {
		t.Fatalf("created greeting row = %+v", greeting)
	}
	if hits, _ := env.mgr.SearchChat(ctx, chat.ID, "Second", 0); len(hits) != 1 || hits[0].Row.ID != greeting.ID {
		t.Fatalf("created greeting not indexed: %+v", hits)
	}
	changes := drainChanges(ch)
	var sawAppended, sawSettings bool
	for _, c := range changes {
		switch {
		case c.Kind == scroll.ChangeAppended && c.RefID == greeting.ID:
			sawAppended = true
		case c.Kind == scroll.ChangeSettings:
			sawSettings = true
		}
	}
	if !sawAppended || !sawSettings {
		t.Fatalf("add greetings changes = %+v, want appended+settings", changes)
	}

	// A further index change edits the created newest greeting row.
	env.clock.Advance(time.Millisecond)
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, settings.Revision, map[string]any{"greeting_index": 0}, nil); err != nil {
		t.Fatalf("PatchSettings greeting_index: %v", err)
	}
	edited := env.chatRowInDB(chat.ID, greeting.ID)
	if edited.Text != "Hello" || edited.Revision != 2 || edited.UpdatedAt != env.nowMs() {
		t.Fatalf("edited created greeting = %+v", edited)
	}
	changes = drainChanges(ch)
	if len(changes) != 2 || changes[0].Kind != scroll.ChangeEdited || changes[0].OldestTouched != greeting.ID ||
		changes[1].Kind != scroll.ChangeSettings {
		t.Fatalf("edit created greeting changes = %+v", changes)
	}
}

func TestSettingsPatchUnknownPersistedKeysPreserved(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "Unknown"})
	sess, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE chat_settings SET data_json = ? WHERE id = 1`,
			`{"actions.toggles.db":false,"future.unknown":{"nested":1},"another.unknown":["x"]}`)
		return err
	}); err != nil {
		sess.Release()
		t.Fatalf("seed unknown settings: %v", err)
	}
	sess.Release()

	got, err := env.mgr.GetSettings(ctx, chat.ID)
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	if got.Values["future.unknown"] == nil || got.Values["another.unknown"] == nil {
		t.Fatalf("GetSettings dropped unknown persisted keys: %v", got.Values)
	}
	// Patching a valid key works despite unknown persisted keys and preserves
	// the unknown entries untouched.
	patched, err := env.mgr.PatchSettings(ctx, chat.ID, 1, map[string]any{"actions.toggles.db": true}, nil)
	if err != nil {
		t.Fatalf("PatchSettings with unknown persisted keys: %v", err)
	}
	if patched.Revision != 2 || patched.Values["actions.toggles.db"] != true {
		t.Fatalf("patched = %+v", patched)
	}
	future, ok := patched.Values["future.unknown"].(map[string]any)
	if !ok || future["nested"] != float64(1) {
		t.Fatalf("unknown persisted key changed: %#v", patched.Values["future.unknown"])
	}
	if another, ok := patched.Values["another.unknown"].([]any); !ok || len(another) != 1 || another[0] != "x" {
		t.Fatalf("second unknown key changed: %#v", patched.Values["another.unknown"])
	}
	// Clearing a valid key also preserves unknown entries.
	cleared, err := env.mgr.PatchSettings(ctx, chat.ID, patched.Revision, nil, []string{"actions.toggles.db"})
	if err != nil {
		t.Fatalf("clear valid key with unknown persisted keys: %v", err)
	}
	if _, present := cleared.Values["actions.toggles.db"]; present {
		t.Fatalf("valid key not cleared: %v", cleared.Values)
	}
	if cleared.Values["future.unknown"] == nil {
		t.Fatalf("unknown key lost on clear: %v", cleared.Values)
	}
	// Patch/clear inputs still reject unknown keys.
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, cleared.Revision, map[string]any{"future.unknown": 2}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("patch unknown key err = %v, want validation", err)
	}
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, cleared.Revision, nil, []string{"future.unknown"}); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("clear unknown key err = %v, want validation", err)
	}
	// Malformed known keys still reject during typed projection.
	sess, err = env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatalf("Acquire: %v", err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx,
			`UPDATE chat_settings SET data_json = ? WHERE id = 1`,
			`{"actions.toggles.db":"not-bool","future.unknown":true}`)
		return err
	}); err != nil {
		sess.Release()
		t.Fatalf("seed malformed known key: %v", err)
	}
	sess.Release()
	if _, err := env.mgr.PatchSettings(ctx, chat.ID, cleared.Revision, map[string]any{"actions.toggles.db": true}, nil); !apperr.Is(err, apperr.CodeValidation) {
		t.Fatalf("malformed known persisted key err = %v, want validation", err)
	}
}

func TestCreateChatProfileInsertFailureCleansUpFiles(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	env.addUniverse("u1", "Mira", UniverseScenario{Name: "night", Greetings: []string{"hi"}})
	if err := env.profile.Close(); err != nil {
		t.Fatalf("close profile db: %v", err)
	}
	if _, err := env.mgr.Create(ctx, CreateInput{Name: "Orphan", UniverseID: "u1", Scenario: "night"}); err == nil {
		t.Fatal("Create with closed profile DB = nil, want error")
	}
	if files := env.chatFiles(); len(files) != 0 {
		t.Fatalf("profile insert failure left chat files: %v", files)
	}
}

func TestLegacySettingsRowMissing(t *testing.T) {
	env := newChatEnv(t)
	ctx := context.Background()
	chat := env.createChat(CreateInput{Name: "NoSettings"})
	sess, err := env.store.Acquire(ctx, chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := sess.DB.Write(ctx, func(tx storage.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM chat_settings`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	sess.Release()
	if _, err := env.mgr.GetSettings(ctx, chat.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("GetSettings missing row err = %v", err)
	}
}

var _ = filepath.Join
var _ = storage.ErrNoRows
