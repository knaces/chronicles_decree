package space_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"chronicles-decree/server/internal/apperr"
	"chronicles-decree/server/internal/chat"
	"chronicles-decree/server/internal/space"
	"chronicles-decree/server/internal/uistate"
)

func TestChatDeleteClearsChatScopedUIStateAndPublishesScopeRemoved(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp, release, err := m.BeginUse(ctx, "acct-ui-scope")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Scope Cleanup Chat"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	chatScope := "chat:" + created.ID

	// Feed replay from seq 0: collect persisted events and wait for the
	// scope_removed event emitted by the chat delete hook.
	feedCtx, cancelFeed := context.WithCancel(ctx)
	defer cancelFeed()
	feedEvents := make(chan uistate.Event, 64)
	feedDone := make(chan error, 1)
	go func() {
		feedDone <- sp.UIState.Feed(feedCtx, 0, func(ev uistate.Event) error {
			feedEvents <- ev
			return nil
		})
	}()

	value := json.RawMessage(`{"open":true}`)
	putRow := func(ui, namespace, key, scope string) {
		t.Helper()
		if _, err := sp.UIState.Put(ctx, ui, namespace, key, uistate.PutRequest{
			Scope: scope, Revision: 0, Value: &value,
		}); err != nil {
			t.Fatalf("UIState.Put(%s/%s/%s@%s): %v", ui, namespace, key, scope, err)
		}
	}
	putRow("ui1", "layout", "panel", chatScope)
	putRow("ui2", "drafts", "composer", chatScope)
	putRow("ui1", "layout", "panel", "chat:other-chat")
	putRow("ui1", "layout", "global", "ui")

	// Subscribe after setup puts so only the delete notification is observed.
	notifyEvents, unsubscribe := sp.Notify.Subscribe(uistate.TopicChanged)
	defer unsubscribe()

	info, err := sp.Chat.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Chat.Get: %v", err)
	}
	if err := sp.Chat.Delete(ctx, created.ID, info.Revision); err != nil {
		t.Fatalf("Chat.Delete: %v", err)
	}

	// Every chat-scoped row across UI ids is gone.
	for _, tc := range []struct{ ui, namespace, key string }{
		{"ui1", "layout", "panel"},
		{"ui2", "drafts", "composer"},
	} {
		if _, err := sp.UIState.Get(ctx, tc.ui, tc.namespace, tc.key, chatScope); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("chat-scoped row %s/%s/%s after delete err = %v, want not_found",
				tc.ui, tc.namespace, tc.key, err)
		}
	}
	// Unrelated chat and ui scopes are retained.
	if _, err := sp.UIState.Get(ctx, "ui1", "layout", "panel", "chat:other-chat"); err != nil {
		t.Fatalf("unrelated chat scope row missing after delete: %v", err)
	}
	if _, err := sp.UIState.Get(ctx, "ui1", "layout", "global", "ui"); err != nil {
		t.Fatalf("unrelated ui scope row missing after delete: %v", err)
	}

	// AfterDeleteChat calls PublishChanged, which notifies with seq 0.
	select {
	case ev := <-notifyEvents:
		if ev.Topic != uistate.TopicChanged {
			t.Fatalf("notify topic = %q, want %q", ev.Topic, uistate.TopicChanged)
		}
		if seq, ok := ev.Payload.(int64); !ok || seq != 0 {
			t.Fatalf("uistate notify payload = %#v, want int64(0) from PublishChanged", ev.Payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for uistate changed notification")
	}

	var scopeEvent *uistate.Event
	deadline := time.After(2 * time.Second)
	for scopeEvent == nil {
		select {
		case ev := <-feedEvents:
			if ev.Op == "scope_removed" {
				evCopy := ev
				scopeEvent = &evCopy
			}
		case <-deadline:
			t.Fatal("timed out waiting for scope_removed feed event")
		}
	}
	if scopeEvent.Scope != chatScope || scopeEvent.UI != "" || scopeEvent.Namespace != "" ||
		scopeEvent.Key != "" || scopeEvent.Revision != 0 {
		t.Fatalf("scope_removed event = %+v", *scopeEvent)
	}

	cancelFeed()
	select {
	case err := <-feedDone:
		if err != nil {
			t.Fatalf("UIState.Feed: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("UIState.Feed did not stop after cancel")
	}
}

func TestChatDeleteConflictEmitsNoScopeRemovedAndRetrySucceeds(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	clk := newTestClock()
	m := space.NewManager(dataDir, loadShippedDefaults(t), clk.Now, space.Options{IdleTTL: time.Hour})
	t.Cleanup(func() { _ = m.Close(ctx) })

	sp, release, err := m.BeginUse(ctx, "acct-ui-conflict")
	if err != nil {
		t.Fatalf("BeginUse: %v", err)
	}
	defer release()

	created, err := sp.Chat.Create(ctx, chat.CreateInput{Name: "Conflict Chat"})
	if err != nil {
		t.Fatalf("Chat.Create: %v", err)
	}
	chatScope := "chat:" + created.ID
	value := json.RawMessage(`{"open":true}`)
	putRow := func(ui, namespace, key, scope string) {
		t.Helper()
		if _, err := sp.UIState.Put(ctx, ui, namespace, key, uistate.PutRequest{
			Scope: scope, Revision: 0, Value: &value,
		}); err != nil {
			t.Fatalf("UIState.Put(%s/%s/%s@%s): %v", ui, namespace, key, scope, err)
		}
	}
	putRow("ui1", "layout", "panel", chatScope)
	putRow("ui2", "drafts", "composer", chatScope)
	putRow("ui1", "layout", "panel", "chat:other-chat")

	feedCtx, cancelFeed := context.WithCancel(ctx)
	defer cancelFeed()
	feedEvents := make(chan uistate.Event, 64)
	feedDone := make(chan error, 1)
	go func() {
		feedDone <- sp.UIState.Feed(feedCtx, 0, func(ev uistate.Event) error {
			feedEvents <- ev
			return nil
		})
	}()
	awaitFeed := func() uistate.Event {
		t.Helper()
		select {
		case ev := <-feedEvents:
			return ev
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for feed event")
			return uistate.Event{}
		}
	}
	var lastPutSeq int64
	for i := 0; i < 3; i++ {
		ev := awaitFeed()
		if ev.Op != "put" {
			t.Fatalf("initial feed event %d = %+v, want put", i, ev)
		}
		lastPutSeq = ev.Seq
	}

	info, err := sp.Chat.Get(ctx, created.ID)
	if err != nil {
		t.Fatalf("Chat.Get: %v", err)
	}
	if err := sp.Chat.Delete(ctx, created.ID, info.Revision+1); !apperr.Is(err, apperr.CodeConflict) {
		t.Fatalf("stale Chat.Delete err = %v, want conflict", err)
	}
	for _, tc := range []struct{ ui, namespace, key string }{
		{"ui1", "layout", "panel"},
		{"ui2", "drafts", "composer"},
	} {
		if _, err := sp.UIState.Get(ctx, tc.ui, tc.namespace, tc.key, chatScope); err != nil {
			t.Fatalf("chat-scoped row %s/%s/%s removed by conflict delete: %v", tc.ui, tc.namespace, tc.key, err)
		}
	}
	select {
	case ev := <-feedEvents:
		t.Fatalf("conflict delete emitted feed event %+v", ev)
	case <-time.After(150 * time.Millisecond):
	}

	if err := sp.Chat.Delete(ctx, created.ID, info.Revision); err != nil {
		t.Fatalf("retry Chat.Delete: %v", err)
	}
	scopeEvent := awaitFeed()
	if scopeEvent.Op != "scope_removed" || scopeEvent.Scope != chatScope || scopeEvent.Seq != lastPutSeq+1 ||
		scopeEvent.UI != "" || scopeEvent.Namespace != "" || scopeEvent.Key != "" || scopeEvent.Revision != 0 {
		t.Fatalf("scope_removed event = %+v (last put seq %d)", scopeEvent, lastPutSeq)
	}
	for _, tc := range []struct{ ui, namespace, key string }{
		{"ui1", "layout", "panel"},
		{"ui2", "drafts", "composer"},
	} {
		if _, err := sp.UIState.Get(ctx, tc.ui, tc.namespace, tc.key, chatScope); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("chat-scoped row %s/%s/%s after retry err = %v, want not_found", tc.ui, tc.namespace, tc.key, err)
		}
	}
	if _, err := sp.UIState.Get(ctx, "ui1", "layout", "panel", "chat:other-chat"); err != nil {
		t.Fatalf("unrelated chat scope row missing after retry: %v", err)
	}
	select {
	case ev := <-feedEvents:
		t.Fatalf("retry delete emitted extra feed event %+v", ev)
	case <-time.After(150 * time.Millisecond):
	}

	cancelFeed()
	select {
	case err := <-feedDone:
		if err != nil {
			t.Fatalf("UIState.Feed: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("UIState.Feed did not stop after cancel")
	}
}
